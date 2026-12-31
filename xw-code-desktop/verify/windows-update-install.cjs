// Runs real installers and their uninstallers. Only use a fresh hosted CI VM.
const assert = require('node:assert/strict')
const { execFile, spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { promisify } = require('node:util')
const { version } = require('../package.json')

const run = promisify(execFile)
const owner = path.join(__dirname, 'windows-update-owner.cjs')
async function powershell(script, env = process.env) {
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const encoded = Buffer.from("$ErrorActionPreference='Stop'\n" + script, 'utf16le').toString('base64')
  return (await run(shell, ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true, timeout: 45_000, env,
  })).stdout.trim()
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

const assertFreshMachine = `
$id = '93c23918-ae16-52d5-a76a-4ce2e081ad5c'
foreach ($hive in 'HKCU:', 'HKLM:') {
  foreach ($software in 'Software', 'Software\\Wow6432Node') {
    if (Test-Path "$hive\\$software\\$id") { throw 'Existing XW Code registration' }
    $entries = Get-ItemProperty "$hive\\$software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*" -ErrorAction SilentlyContinue
    if ($entries | Where-Object { $_.DisplayName -eq 'XW Code' }) { throw 'Existing XW Code installation' }
  }
}
if (Get-Process -Name 'XW Code' -ErrorAction SilentlyContinue) { throw 'Existing XW Code process' }
`

const updatedVersion = `
$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'XW Code.exe' OR Name = 'Portable.exe'")
$launcher = $procs | Where-Object { $_.ExecutablePath -eq $env:XW_TEST_EXECUTABLE -and $_.CommandLine -match ' --updated( |$)' }
if ($launcher) {
  $main = if ($env:XW_TEST_KIND -eq 'nsis') { $launcher } else {
    $procs | Where-Object { $_.ParentProcessId -in $launcher.ProcessId -and $_.Name -eq 'XW Code.exe' }
  }
  if ($main) { [Diagnostics.FileVersionInfo]::GetVersionInfo(@($main)[0].ExecutablePath).FileVersion }
}
`

async function testPackage(root, kind, file) {
  const dir = path.join(root, kind)
  const userData = path.join(dir, 'profile')
  const install = path.join(dir, 'install')
  const temp = path.join(dir, 'temp')
  const executable = path.join(install, kind === 'nsis' ? 'XW Code.exe' : 'Portable.exe')
  await Promise.all([userData, install, temp].map(folder => fs.mkdir(folder, { recursive: true })))
  const env = { ...process.env, TEMP: temp, TMP: temp, DSH_DESKTOP_USER_DATA: userData,
    XW_TEST_EXECUTABLE: executable, XW_TEST_KIND: kind }
  const marker = path.join(userData, 'profile-sentinel')
  await fs.writeFile(marker, 'keep')
  const sha256 = await digest(file)
  const license = path.join(install, 'resources/licenses/LICENSE')
  let expectedLicense
  try {
    if (kind === 'nsis') {
      // NSIS requires an unquoted /D= as the final argument.
      assert.ok(!/\s/.test(install), 'Runner temp path must support the silent NSIS /D= argument.')
      await run(file, ['/S', '/currentuser', '/D=' + install], { windowsHide: true, env, timeout: 180_000 })
      // Exercise saved-port recovery in the real installed app before testing
      // its updater. The regression owns a separate temporary profile.
      const recovery = await run(process.execPath, [path.join(__dirname, 'windows-port-recovery.mjs'), executable], {
        windowsHide: true, env, timeout: 300_000,
      })
      console.log(recovery.stdout.trim())
      expectedLicense = await digest(license)
      await fs.writeFile(license, 'replaced when the setup actually runs')
    } else {
      await fs.copyFile(file, executable)
      await fs.utimes(executable, new Date('2000-01-01'), new Date('2000-01-01'))
    }
    const plan = { kind, executable, file, version, sha256, userData, packaged: true }
    // Descendants can survive this process by design. Wait for the old
    // launcher to exit, independent of handles inherited by the new app.
    await new Promise((resolve, reject) => {
      const launcher = spawn(executable, [owner], { windowsHide: true, stdio: 'ignore', timeout: 240_000, env: {
        ...env, ELECTRON_RUN_AS_NODE: '1', XW_TEST_UPDATE: JSON.stringify(plan),
      } })
      launcher.once('error', reject)
      launcher.once('exit', (code, signal) => {
        if (code === 0) resolve()
        else reject(new Error('Update launcher exited: ' + (signal || code)))
      })
    }).catch(async error => { throw new Error(await fs.readFile(path.join(userData, 'owner-error'), 'utf8').catch(() => error.message)) })
    assert.equal(await fs.readFile(path.join(userData, 'armed'), 'utf8'), 'ready')
    const deadline = Date.now() + 180_000
    let status, observed
    do {
      const failure = await fs.readFile(path.join(userData, 'update-install-error.txt'), 'utf8').catch(() => '')
      assert.ok(!failure, failure)
      try { status = JSON.parse(await fs.readFile(path.join(userData, 'desktop-status.json'), 'utf8')) } catch {}
      if (status) observed = await powershell(updatedVersion, env)
      if (observed) break
      await sleep(500)
    } while (Date.now() < deadline)
    assert.equal(observed, version, 'Expected the packaged app to relaunch with --updated')
    assert.equal(path.resolve(status.userData).toLowerCase(), userData.toLowerCase())
    assert.equal(await fs.readFile(marker, 'utf8'), 'keep')
    if (kind === 'nsis') assert.equal(await digest(license), expectedLicense)
    else {
      assert.equal(await digest(executable), sha256)
      assert.ok((await fs.stat(executable)).mtimeMs > Date.UTC(2001, 0), 'Portable launcher was not replaced')
    }
    console.log('Verified ' + kind + ' update, running version ' + observed + ', original profile preserved.')
  } finally {
    // Match private test executables, including the portable extraction directory.
    await powershell(`
      $prefix = $env:XW_TEST_ROOT + '\\'
      Get-CimInstance Win32_Process | Where-Object {
        $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
      } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    `, { ...env, XW_TEST_ROOT: dir })
    if (kind === 'nsis') {
      const uninstall = path.join(install, 'Uninstall XW Code.exe')
      if (await fs.stat(uninstall).catch(() => null)) {
        await run(uninstall, ['/S', '/currentuser', '_?=' + install], { windowsHide: true, env, timeout: 180_000 })
      }
    }
  }
}

async function main() {
  assert.ok(process.platform === 'win32' && process.arch === 'x64' && process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' && process.env.RUNNER_OS === 'Windows' && process.env.RUNNER_TEMP,
    'This installer test is restricted to disposable GitHub-hosted Windows x64 runners.')
  const [setup, portable] = process.argv.slice(2)
  assert.equal(path.basename(setup), 'XW-Code-Setup-' + version + '-x64.exe')
  assert.equal(path.basename(portable), 'XW-Code-' + version + '-win-x64-portable.exe')
  await powershell(assertFreshMachine)
  const root = await fs.mkdtemp(path.join(await fs.realpath(process.env.RUNNER_TEMP), 'xw-update-'))
  try {
    await testPackage(root, 'nsis', path.resolve(setup))
    await testPackage(root, 'portable', path.resolve(portable))
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
