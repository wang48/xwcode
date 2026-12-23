import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import updater from '../src/macos-update.cjs'

assert.equal(process.platform, 'darwin', 'The update smoke test needs a macOS login session.')
const run = promisify(execFile)
const binary = app => path.join(app, 'Contents/MacOS/XW Code')
const helper = app => path.join(app, 'Contents/Helpers/XW Code Update')

// Model the main process: only exit after the updater is waiting for our PID.
if (process.argv[2] === '--apply') {
  const [app, file, version, sha256, userData] = process.argv.slice(3)
  const target = await updater.getMacUpdateTarget({ execPath: binary(app), arch: process.arch })
  assert.equal(target?.kind, 'mac')
  await updater.applyMacUpdate({ target, file, version, sha256, userData })
} else if (process.argv[2] === '--rollback') {
  const child = spawn(helper(process.argv[3]), process.argv.slice(3), {
    detached: true, stdio: ['ignore', 'pipe', 'ignore'],
  })
  const ready = []
  for await (const chunk of child.stdout) ready.push(chunk)
  assert.equal(Buffer.concat(ready).toString(), 'ready\n')
  console.log(child.pid)
  child.unref()
} else {
  const [source, zip] = process.argv.slice(2)
  assert.ok(source?.endsWith('.app') && zip?.endsWith('.zip'), 'Supply the extracted app and its release ZIP.')
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'xw-mac-update-')))
  const profile = path.join(root, 'profile')
  const installed = path.join(root, 'XW Code.app')
  const marker = path.join(profile, 'persisted-data')
  const archive = path.resolve(zip)
  const args = ['-c', 'Print :CFBundleShortVersionString', path.join(source, 'Contents/Info.plist')]
  const { stdout } = await run('/usr/libexec/PlistBuddy', args)
  const version = stdout.trim()
  async function until(probe, description, timeout = 90_000) {
    const deadline = Date.now() + timeout
    do {
      const value = await probe()
      if (value) return value
      await sleep(200)
    } while (Date.now() < deadline)
    assert.fail(description)
  }
  async function installedPid() {
    const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,comm='])
    for (const line of stdout.split('\n')) {
      const match = line.trim().match(/^(\d+)\s+(.+)$/)
      if (match && match[2].endsWith('/Contents/MacOS/XW Code') &&
          await realpath(match[2]).catch(() => '') === binary(installed)) return Number(match[1])
    }
  }
  try {
    await mkdir(profile)
    await writeFile(marker, 'keep')
    await mkdir(path.dirname(binary(installed)), { recursive: true })
    await mkdir(path.dirname(helper(installed)), { recursive: true })
    // A copied system executable does not make a valid signed app bundle and
    // macOS may kill its nested helper before the rollback test even starts.
    const fixture = path.join(root, 'original.c')
    await writeFile(fixture, `
      #include <fcntl.h>
      #include <stdlib.h>
      #include <unistd.h>
      int main(void) {
        const char *profile = getenv("DSH_DESKTOP_USER_DATA");
        if (!profile || chdir(profile) != 0) return 1;
        return open("rollback-started", O_WRONLY | O_CREAT | O_EXCL, 0600) < 0;
      }
    `)
    await run('/usr/bin/xcrun', ['clang', fixture, '-o', binary(installed)])
    await copyFile(helper(source), helper(installed))
    await copyFile(path.join(source, 'Contents/Info.plist'), path.join(installed, 'Contents/Info.plist'))
    await run('/usr/bin/codesign', ['--force', '--sign', '-', installed])
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed])
    const originalInode = (await stat(installed)).ino
    const target = await updater.getMacUpdateTarget({ execPath: binary(installed), arch: process.arch })
    const corrupt = path.join(root, 'incomplete.zip')
    await writeFile(corrupt, 'incomplete')
    await assert.rejects(updater.applyMacUpdate({ target, file: corrupt, version, sha256: '0'.repeat(64), userData: profile }), /校验失败/)
    assert.equal((await stat(installed)).ino, originalInode)

    // Test post-quit recovery independently of the archive/signature preflight.
    const stage = await mkdtemp(path.join(root, '.xw-code-update-'))
    await mkdir(path.join(stage, 'XW Code.app'))
    const recovery = await run(process.execPath, [process.argv[1], '--rollback', installed, stage, profile], { timeout: 30_000 })
    const recoveryPid = Number(recovery.stdout.trim())
    assert.ok(Number.isInteger(recoveryPid) && recoveryPid > 1)
    await until(() => {
      try { process.kill(recoveryPid, 0); return false }
      catch (error) { if (error.code === 'ESRCH') return true; throw error }
    }, 'The recovery helper did not finish', 150_000)
    const report = path.join(profile, 'update-install-error.txt')
    await until(() => readFile(report, 'utf8').catch(() => ''), 'Missing launch failure report')
    assert.match(await readFile(report, 'utf8'), /已恢复原版本/)
    assert.equal((await stat(installed)).ino, originalInode)
    await until(() => stat(path.join(profile, 'rollback-started')).catch(() => null), 'Restored app did not start with its original profile')
    await until(async () => !await installedPid(), 'Original test executable did not exit')
    await rm(report)

    const hash = createHash('sha256')
    for await (const chunk of createReadStream(archive)) hash.update(chunk)
    await run(process.execPath, [process.argv[1], '--apply', installed, archive, version, hash.digest('hex'), profile], { timeout: 240_000 })
    await until(installedPid, 'The installed app was not relaunched')
    await until(() => readFile(path.join(profile, 'desktop-status.json'), 'utf8').catch(() => ''), 'The app did not reopen the original profile')
    assert.notEqual((await stat(installed)).ino, originalInode)
    assert.equal(await readFile(marker, 'utf8'), 'keep')
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed])
    console.log('Verified macOS atomic replacement, rollback and restart using the existing profile.')
  } finally {
    const pid = await installedPid()
    if (pid) {
      process.kill(pid, 'SIGTERM')
      await until(async () => !await installedPid(), 'Test app still running', 20_000)
    }
    await rm(root, { recursive: true, force: true })
  }
}
