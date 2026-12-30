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

async function temporaryProfile(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  // The worker can acknowledge rejection just before releasing the staged file.
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))
  return dir
}

// Measure the runner's first Windows PowerShell startup separately. The real
// target probe below still runs once with its production deadline.
test('Windows PowerShell can serialize a fixture before probing update targets', windows, async t => {
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const start = performance.now()
  try {
    const { stdout } = await run(shell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '@{ ready = $true } | ConvertTo-Json -Compress',
    ], { windowsHide: true, timeout: 60000 })
    assert.deepEqual(JSON.parse(stdout), { ready: true })
  } finally {
    t.diagnostic(`Windows PowerShell startup and JSON serialization took ${Math.round(performance.now() - start)} ms`)
  }
})

test('unpacked Windows executables and inherited portable variables are not update targets', windows, async () => {
  assert.equal(await getWindowsUpdateTarget({
    execPath: process.execPath, env: { ...process.env, PORTABLE_EXECUTABLE_FILE: 'C:\\stale.exe' }, arch: 'x64',
  }), null)
})

test('Windows helper rejects a changed staged file before shutdown', windows, async t => {
  const userData = await temporaryProfile(t, 'xw-staged-')
  const file = path.join(userData, 'candidate.exe')
  await fs.writeFile(file, 'changed')
  await assert.rejects(applyWindowsUpdate({
    file, target: { kind: 'nsis', executable: process.execPath, scope: 'currentuser' },
    userData, version: '1.0.0', sha256: '0'.repeat(64),
  }), /checksum/)
  assert.deepEqual(await fs.readdir(userData), ['candidate.exe'])
  // Failure is final when the call rejects: neither the file nor the
  // worker's working directory should still be held by PowerShell.
  await fs.truncate(file, 0)
  await fs.rename(userData, userData + '-released')
  await fs.rename(userData + '-released', userData)
})

// A GUI app may have no console or a NUL device. A pipe would point at
// the updater's short-lived broker and fail as soon as the app logs.
const inspectStreams = `
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern IntPtr GetStdHandle(int id);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern uint GetFileType(IntPtr handle);
    static void RecordStreams(string dir, string label) {
        if (label == "stdio") File.WriteAllText(Path.Combine(dir, "relaunch-profile"),
            Environment.GetEnvironmentVariable("DSH_DESKTOP_USER_DATA") ?? "");
        File.WriteAllText(Path.Combine(dir, label), String.Join(",", new uint[] {
            GetFileType(GetStdHandle(-10)), GetFileType(GetStdHandle(-11)), GetFileType(GetStdHandle(-12))
        }));
    }
`

// A small native process holds its executable open exactly as the NSIS
// portable launcher does while its child (the application) is running.
const launcherSource = `
using System;
using System.IO;
using System.Diagnostics;
class Launcher {
    ${inspectStreams}
    static int Main(string[] args) {
        string dir = Environment.GetEnvironmentVariable("XW_TEST_PROFILE");
        if (File.Exists(Path.Combine(dir, "armed"))) {
            RecordStreams(dir, "stdio");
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
[assembly: System.Reflection.AssemblyFileVersion("1.0.1.0")]
class Launcher {
    ${inspectStreams}
    static void Main(string[] args) {
        string dir = Environment.GetEnvironmentVariable("XW_TEST_PROFILE");
        if (String.Join(" ", args) == "/S --updated /currentuser") {
            RecordStreams(dir, "setup-stdio");
            return;
        }
        RecordStreams(dir, "stdio");
        File.WriteAllText(Path.Combine(dir, "relaunch"), "new " + String.Join(" ", args));
    }
}`

async function compileFixtures(t, sources) {
  const dir = await temporaryProfile(t, "xw update 空格 & '-")
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  for (const [name, source] of Object.entries(sources)) {
    const input = path.join(dir, name + '.cs')
    await fs.writeFile(input, source)
    await run(csc, ['/nologo', '/target:winexe', '/out:' + path.join(dir, name + '.exe'), input], { windowsHide: true })
  }
  return dir
}

async function checkRelaunch(dir, expected) {
  let result
  for (let i = 0; i < 100 && !result; i++) {
    result = await fs.readFile(path.join(dir, 'relaunch'), 'utf8').catch(() => '')
    if (!result) await delay(100)
  }
  assert.equal(result, expected)
  assert.equal(await fs.readFile(path.join(dir, 'relaunch-profile'), 'utf8'), dir)
  assert.match(await fs.readFile(path.join(dir, 'stdio'), 'utf8'), /^[02],[02],[02]$/,
    'stdin, stdout and stderr must not inherit a pipe from the exited update broker')
}

test('NSIS helper launches the installer and updated app without broker pipes', windows, async t => {
  // Both executables are inert WinExe probes. Do not install or change registration.
  const userData = await compileFixtures(t, { app: upgradedSource })
  const executable = path.join(userData, 'app.exe')
  const file = path.join(userData, 'setup.exe')
  await fs.copyFile(executable, file)
  const plan = { target: { kind: 'nsis', scope: 'currentuser', executable }, file, userData, version: '1.0.1.0',
    sha256: createHash('sha256').update(await fs.readFile(file)).digest('hex') }
  await run(process.execPath, ['-e', "require('./windows-update.cjs').applyWindowsUpdate(JSON.parse(process.env.XW_TEST_UPDATE))"], {
    cwd: path.join(__dirname, '../src'), windowsHide: true, timeout: 30000,
    env: { ...process.env, XW_TEST_UPDATE: JSON.stringify(plan), XW_TEST_PROFILE: userData },
  })
  await checkRelaunch(userData, 'new --updated')
  assert.match(await fs.readFile(path.join(userData, 'setup-stdio'), 'utf8'), /^[02],[02],[02]$/)
})

test('portable restart swaps verified bytes, and restores the old launcher if starting the new file fails', windows, async t => {
  const dir = await compileFixtures(t, { old: launcherSource, new: upgradedSource })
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
    await checkRelaunch(userData, rollback ? 'old' : 'new --updated')
    assert.deepEqual(await fs.readFile(executable), rollback ? old : candidate)
    assert.equal(await fs.readFile(path.join(userData, 'settings.json'), 'utf8'), 'preserve this profile')
    assert.equal((await fs.readdir(userData)).includes('update-install-error.txt'), rollback)
    assert.equal((await fs.readdir(userData)).some(name => name.startsWith('.xw-update-')), false)
  }
})

// These checks also start and replace Windows executables. Run them in
// sequence with the updater, not during its cold PowerShell startup.
require('./windows-agent-cases.cjs')
