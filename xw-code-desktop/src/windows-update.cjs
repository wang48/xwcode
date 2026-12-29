const fs = require('node:fs')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')

const run = promisify(execFile)
const powershell = () => path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
// Encode literal multiline scripts without applying another layer of Windows
// command-line quoting. All paths and other arguments are supplied as data.
const argumentsFor = script => ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
  Buffer.from(script, 'utf16le').toString('base64')]
const sameFile = (a, b) => typeof a === 'string' && path.win32.isAbsolute(a) && typeof b === 'string' && path.win32.isAbsolute(b) &&
  path.win32.resolve(a).toLowerCase() === path.win32.resolve(b).toLowerCase()

// Windows PowerShell cannot run with libuv's detached console flags. A child
// started normally by libuv belongs to its kill-on-parent-exit job instead.
// Let this short-lived broker launch the actual worker with CreateNoWindow
// and wait for its acknowledgement, leaving it independent of Electron.
const startWorker = `
$ErrorActionPreference = 'Stop'
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = (Get-Process -Id $PID).Path
$start.Arguments = '-NoLogo -NoProfile -NonInteractive -Command "& ([ScriptBlock]::Create($env:XW_UPDATE_WORKER))"'
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$worker = [Diagnostics.Process]::Start($start)
try {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $ack = ($env:XW_UPDATE_PLAN | ConvertFrom-Json).ack
  while (![IO.File]::Exists($ack)) {
    if ($worker.WaitForExit(50)) {
      if (![IO.File]::Exists($ack)) {
        [IO.File]::WriteAllText($ack, ('Update helper exited before acknowledgement (' + $worker.ExitCode + ').'))
      }
      break
    }
    if ($clock.ElapsedMilliseconds -ge 120000) { $worker.Kill(); exit 1 }
  }
  # Only a ready worker must outlive this broker. A rejected package
  # still has an open stream and working directory until the worker exits.
  if ([IO.File]::ReadAllText($ack) -ne 'ready') {
    $remaining = [Math]::Max(0, 120000 - [int]$clock.ElapsedMilliseconds)
    if (!$worker.WaitForExit($remaining)) { $worker.Kill(); exit 1 }
  }
} finally {
  $worker.Dispose()
}
`

// electron-builder UUID.v5(build.appId, ELECTRON_BUILDER_NS_UUID). Query the
// same 64-bit registry view NSIS uses, including custom installation folders.
const probe = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$key = 'Software\\93c23918-ae16-52d5-a76a-4ce2e081ad5c'
$parentPath = $null
if ($env:PORTABLE_EXECUTABLE_FILE) {
  try { $parentPath = [Diagnostics.Process]::GetProcessById([int]$env:XW_UPDATE_PARENT).MainModule.FileName } catch {}
}
function Read-InstallLocation([string]$root) {
  try { [Microsoft.Win32.Registry]::GetValue(($root + '\\' + $key), 'InstallLocation', $null) }
  catch { 'unreadable' }
}
@{
  launcher = $parentPath
  currentuser = Read-InstallLocation 'HKEY_CURRENT_USER'
  allusers = Read-InstallLocation 'HKEY_LOCAL_MACHINE'
} | ConvertTo-Json -Compress
`

async function getWindowsUpdateTarget({ execPath, env, arch, unavailable = () => null }) {
  if (process.platform !== 'win32' || arch !== 'x64') return unavailable('Windows 应用内更新仅支持 x64 客户端。')
  const { stdout } = await run(powershell(), argumentsFor(probe), {
    windowsHide: true, timeout: 15000, env: { ...env, XW_UPDATE_PARENT: String(process.ppid) },
  })
  const installed = JSON.parse(stdout)
  if (env.PORTABLE_EXECUTABLE_FILE && sameFile(installed.launcher, env.PORTABLE_EXECUTABLE_FILE)) {
    return { kind: 'portable', executable: installed.launcher, launcherPid: process.ppid }
  }
  if (path.basename(execPath).toLowerCase() !== 'xw code.exe') return unavailable('请使用已安装的 XW Code 或便携版启动程序检查更新。')
  for (const scope of ['currentuser', 'allusers']) {
    if (!sameFile(installed[scope], path.dirname(execPath))) continue
    // The NSIS all-users installer also uninstalls a parallel per-user copy.
    if (scope === 'allusers' && installed.currentuser) return unavailable('检测到两份安装。请从当前用户的安装目录打开 XW Code 再更新。')
    return { kind: 'nsis', executable: execPath, scope }
  }
  return unavailable(env.PORTABLE_EXECUTABLE_FILE
    ? '无法确认便携版位置，请直接运行原来的便携版程序。'
    : '无法确认安装位置，请从原安装目录打开 XW Code 再更新。')
}

async function applyWindowsUpdate({ target, file, version, sha256, userData }) {
  if (!['nsis', 'portable'].includes(target?.kind) || !path.isAbsolute(file) || !path.isAbsolute(userData) ||
      !path.isAbsolute(target.executable) || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('更新文件或安装位置无效。')
  }
  const script = await fs.promises.readFile(path.join(__dirname, 'windows-update.ps1'), 'utf8')
  const session = await fs.promises.mkdtemp(path.join(userData, '.update-handshake-'))
  const ack = path.join(session, 'result')
  const plan = { ...target, file, version, sha256, userData, ownerPid: process.pid, ack }
  try {
    await new Promise((resolve, reject) => {
      // Both the installer and the relaunched app inherit the worker's
      // standard handles. Use NUL throughout: pipes to this application or
      // the short-lived broker break before the new process can log.
      const broker = spawn(powershell(), argumentsFor(startWorker), {
        windowsHide: true, stdio: 'ignore', cwd: userData,
        env: { ...process.env, XW_UPDATE_PLAN: JSON.stringify(plan), XW_UPDATE_WORKER: script },
      })
      broker.once('error', reject)
      broker.once('exit', code => {
        code === 0 ? resolve() : reject(new Error('准备更新失败。'))
      })
    })
    const result = await fs.promises.readFile(ack, 'utf8').catch(() => '')
    if (result !== 'ready') throw new Error(result || '更新程序未能启动。')
  } finally {
    await fs.promises.rm(session, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { getWindowsUpdateTarget, applyWindowsUpdate }
