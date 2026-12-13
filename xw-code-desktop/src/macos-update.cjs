const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')

const run = promisify(execFile)
const io = fs.promises
const name = 'XW Code'
const identifier = 'com.deepseek.dsh.remote.desktop'
const helperPath = bundle => path.join(bundle, 'Contents', 'Helpers', 'XW Code Update')

async function getMacUpdateTarget({ execPath, arch, unavailable = () => null }) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(arch)) return unavailable('当前系统架构不支持应用内更新。')
  try {
    const executable = await io.realpath(execPath)
    const bundle = path.resolve(executable, '../../..')
    if (!bundle.endsWith('.app') || executable !== path.join(bundle, 'Contents', 'MacOS', name) ||
        bundle.includes('/AppTranslocation/')) return unavailable('请将 XW Code 拖入「应用程序」，从那里重新打开后再检查更新。')
    try { await io.access(path.dirname(bundle), fs.constants.W_OK | fs.constants.X_OK) }
    catch { return unavailable('当前位置不可写。请将 XW Code 移到可写的「应用程序」目录并重新打开。') }
    try { await io.access(helperPath(bundle), fs.constants.X_OK) }
    catch { return unavailable('更新助手不可用。请从发布页下载完整的 macOS 应用。') }
    return { kind: 'mac', bundle, arch }
  } catch { return unavailable('无法确认应用位置，请从「应用程序」重新打开 XW Code。') }
}

async function readBundleKey(bundle, key) {
  const plist = path.join(bundle, 'Contents', 'Info.plist')
  const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, plist])
  return stdout.trim()
}

async function armHelper(target, stage, userData) {
  const helper = spawn(helperPath(target.bundle), [target.bundle, stage, userData], {
    detached: true, stdio: ['ignore', 'pipe', 'ignore'],
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('更新程序未能就绪，请稍后重试。')), 15_000)
      const finish = (callback, result) => { clearTimeout(timer); callback(result) }
      helper.once('error', err => finish(reject, err))
      helper.once('exit', () => finish(reject, new Error('无法准备更新，请先关闭其他 XW Code 实例或检查安装目录的写入权限。')))
      let message = ''
      helper.stdout.setEncoding('utf8')
      helper.stdout.on('data', chunk => {
        message += chunk
        if (message === 'ready\n') finish(resolve)
      })
    })
  } catch (error) {
    helper.kill()
    throw error
  } finally {
    helper.stdout.destroy()
    helper.unref()
  }
}

async function applyMacUpdate({ target, file, version, sha256, userData }) {
  const checked = await getMacUpdateTarget({ execPath: path.join(target.bundle, 'Contents/MacOS', name), arch: target.arch })
  if (!checked || checked.bundle !== target.bundle) throw new Error('请将 XW Code 移到可写的应用程序目录后再更新。')
  const profile = await io.realpath(userData)
  if (profile === target.bundle || profile.startsWith(target.bundle + path.sep)) {
    throw new Error('请将用户数据移到应用程序包以外再更新。')
  }

  // Prepare and verify on the installation volume while the current app still runs.
  // The exclusive staging directory also keeps the checked bytes stable until ditto reads them.
  const stage = await io.mkdtemp(path.join(path.dirname(target.bundle), '.xw-code-update-'))
  try {
    const archive = path.join(stage, 'release.zip')
    await io.copyFile(file, archive, fs.constants.COPYFILE_FICLONE)
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(archive)) hash.update(chunk)
    if (hash.digest('hex') !== sha256) throw new Error('Mac 更新包校验失败。')
    await run('/usr/bin/ditto', ['-x', '-k', archive, stage])
    await io.unlink(archive)
    const next = path.join(stage, name + '.app')
    const binary = path.join(next, 'Contents', 'MacOS', name)
    if (await io.realpath(binary) !== binary || await readBundleKey(next, 'CFBundleIdentifier') !== identifier ||
        await readBundleKey(next, 'CFBundleShortVersionString') !== version ||
        await readBundleKey(next, 'CFBundleExecutable') !== name) {
      throw new Error('Mac 更新包与当前应用或版本不匹配。')
    }
    // codesign fails if the requested CPU slice is absent; no developer tools required.
    await run('/usr/bin/codesign', ['--display', '--architecture', target.arch === 'x64' ? 'x86_64' : 'arm64', binary])
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next])
    await armHelper(target, stage, profile)
  } catch (error) {
    await io.rm(stage, { recursive: true, force: true })
    throw error
  }
}

module.exports = { getMacUpdateTarget, applyMacUpdate }
