const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const { applyWindowsUpdate, getWindowsUpdateTarget } = require('../src/windows-update.cjs')
const run = promisify(execFile)
const windows = { skip: process.platform !== 'win32' || process.arch !== 'x64' }

test('unpacked Windows executables and inherited portable variables are not update targets', windows, async () => {
  assert.equal(await getWindowsUpdateTarget({
    execPath: process.execPath, env: { ...process.env, PORTABLE_EXECUTABLE_FILE: 'C:\\stale.exe' }, arch: 'x64',
  }), null)
})

test('Windows helper rejects a changed staged file before shutdown', windows, async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'xw-staged-'))
  t.after(() => fs.rm(userData, { recursive: true, force: true }))
  const file = path.join(userData, 'candidate.exe')
  await fs.writeFile(file, 'changed')
  await assert.rejects(applyWindowsUpdate({
    file, target: { kind: 'nsis', executable: process.execPath, scope: 'currentuser' },
    userData, version: '1.0.0', sha256: '0'.repeat(64),
  }), /checksum/)
  assert.deepEqual(await fs.readdir(userData), ['candidate.exe'])
})

// A small native process holds its executable open exactly as the NSIS
// portable launcher does while its child (the application) is running.
const launcherSource = `
using System;
using System.IO;
using System.Diagnostics;
class Launcher {
    static int Main(string[] args) {
        string dir = Environment.GetEnvironmentVariable("XW_TEST_PROFILE");
        if (File.Exists(Path.Combine(dir, "armed"))) {
            File.WriteAllText(Path.Combine(dir, "relaunch"), "old");
            return 0;
        }
        var p = new ProcessStartInfo();
        p.FileName = Environment.GetEnvironmentVariable("XW_TEST_NODE");
        p.Arguments = Environment.GetEnvironmentVariable("XW_TEST_ARGS");
        p.UseShellExecute = false;
        p.CreateNoWindow = true;
        using (var child = Process.Start(p)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}`
const upgradedSource = `
using System;
using System.IO;
class Launcher {
    static void Main(string[] args) {
        File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("XW_TEST_PROFILE"), "relaunch"),
            "new " + String.Join(" ", args));
    }
}`

test('portable restart swaps verified bytes, and restores the old launcher if starting the new file fails', windows, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "xw portable 空格 & '-"))
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  for (const [name, source] of [['old', launcherSource], ['new', upgradedSource]]) {
    const input = path.join(dir, name + '.cs')
    await fs.writeFile(input, source)
    await run(csc, ['/nologo', '/target:winexe', '/out:' + path.join(dir, name + '.exe'), input], { windowsHide: true })
  }
  for (const rollback of [false, true]) {
    const userData = path.join(dir, rollback ? 'rollback' : 'upgrade')
    await fs.mkdir(userData)
    const executable = path.join(userData, 'My renamed app.exe')
    const file = path.join(userData, 'candidate.exe')
    const old = await fs.readFile(path.join(dir, 'old.exe'))
    const candidate = rollback ? Buffer.from('not a Windows executable') : await fs.readFile(path.join(dir, 'new.exe'))
    await fs.writeFile(executable, old)
    await fs.writeFile(file, candidate)
    await fs.writeFile(path.join(userData, 'settings.json'), 'preserve this profile')
    const plan = { kind: 'portable', executable, file, userData, version: '1.0.1',
      sha256: createHash('sha256').update(candidate).digest('hex') }
    await new Promise((resolve, reject) => {
      const launcher = spawn(executable, [], { windowsHide: true, stdio: 'ignore', timeout: 30000, env: {
        ...process.env, PORTABLE_EXECUTABLE_FILE: executable, XW_TEST_UPDATE: JSON.stringify(plan),
        XW_TEST_PROFILE: userData, XW_TEST_NODE: process.execPath, XW_TEST_ARGS: '"' + path.join(__dirname, 'windows-update-owner.cjs') + '"',
      } })
      launcher.once('error', reject)
      launcher.once('exit', code => code === 0 ? resolve() : reject(new Error('Launcher exit ' + code)))
    }).catch(async error => { throw new Error(await fs.readFile(path.join(userData, 'owner-error'), 'utf8').catch(() => error.message)) })
    let result
    for (let i = 0; i < 100 && !result; i++) {
      result = await fs.readFile(path.join(userData, 'relaunch'), 'utf8').catch(() => '')
      if (!result) await delay(100)
    }
    assert.equal(result, rollback ? 'old' : 'new --updated')
    assert.deepEqual(await fs.readFile(executable), rollback ? old : candidate)
    assert.equal(await fs.readFile(path.join(userData, 'settings.json'), 'utf8'), 'preserve this profile')
    assert.equal((await fs.readdir(userData)).includes('update-install-error.txt'), rollback)
    assert.equal((await fs.readdir(userData)).some(name => name.startsWith('.xw-update-')), false)
  }
})
