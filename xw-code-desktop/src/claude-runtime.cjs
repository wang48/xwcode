const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { claudeDesktopRoots, claudeDesktopIndexes, readClaudeIndex, claudeTranscriptVersion, hasClaudeWriter } = require('./claude-native-session.cjs')

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

// The desktop uses the user's Claude CLI. Windows npm shims point to a
// native binary inside the package, so check it alongside each PATH entry.
function resolveClaudeExecutable({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const override = env.CLAUDE_CODE_EXECUTABLE
  if (override && path.isAbsolute(override) && isFile(override) &&
      (platform !== 'win32' || /\.exe$/i.test(override))) return override
  const exe = platform === 'win32' ? 'claude.exe' : 'claude'
  const npmBinary = path.join('node_modules', '@anthropic-ai', 'claude-code', 'bin', exe)
  const candidates = []
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    if (!path.isAbsolute(dir)) continue
    candidates.push(path.join(dir, exe))
    if (platform === 'win32') candidates.push(path.join(dir, npmBinary))
  }
  if (platform === 'win32' && env.APPDATA) candidates.push(path.join(env.APPDATA, 'npm', npmBinary))
  candidates.push(path.join(home, '.local', 'bin', exe), path.join(home, '.claude', 'local', exe))
  // A Finder launch doesn't inherit the shell's Homebrew PATH.
  if (platform === 'darwin') candidates.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude')
  return candidates.find(isFile) ?? ''
}

// Windows Desktop keeps its own Code CLI, sometimes newer than the npm one.
// Limit discovery to the versioned install layout, never a project or index value.
function desktopCliCandidates(options) {
  const children = directory => {
    try {
      if (fs.realpathSync.native(directory) === directory) return fs.readdirSync(directory, { withFileTypes: true })
    } catch { /* Other Desktop profiles are optional. */ }
    return []
  }
  const versions = []
  for (const root of claudeDesktopRoots(options)) {
    const dir = path.join(path.dirname(root), 'claude-code')
    for (const entry of children(dir)) {
      if (entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name)) {
        versions.push({ version: entry.name, dir: path.join(dir, entry.name) })
      }
    }
  }
  const candidates = []
  for (const { dir } of versions.sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true })).slice(0, 6)) {
    for (const build of children(dir)) {
      if (!build.isDirectory() || !/^[0-9a-f]{12}$/i.test(build.name)) continue
      const binary = path.join(dir, build.name, 'claude.exe')
      try {
        if (fs.realpathSync.native(binary) === binary && fs.lstatSync(binary).isFile()) candidates.push(binary)
      } catch { /* Incomplete or removed build. */ }
      if (candidates.length === 3) return candidates
    }
  }
  return candidates
}

// These executables are outside PATH. Check the Windows signature and product
// before even asking for --help. The path is data, never PowerShell source.
async function signedDesktopCli(binary, env, run) {
  if (!env.SystemRoot || !path.isAbsolute(env.SystemRoot)) return false
  const powershell = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    $ErrorActionPreference = 'Stop'
    $env:PSModulePath = $PSHOME + '\\Modules'
    $s = Get-AuthenticodeSignature -LiteralPath $env:XW_CLAUDE_CANDIDATE
    if ($s.Status -eq 'Valid' -and $s.SignerCertificate.GetNameInfo('SimpleName', $false) -eq 'Anthropic, PBC' -and
        [Diagnostics.FileVersionInfo]::GetVersionInfo($env:XW_CLAUDE_CANDIDATE).ProductName -eq 'Claude Code') { 'verified' }
  `
  try {
    const { stdout } = await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...env, XW_CLAUDE_CANDIDATE: binary }, shell: false, windowsHide: true, timeout: 8000,
    })
    return stdout.trim() === 'verified'
  } catch { return false }
}

// Prefer system Node for the ACP adapter. The CLI can lose access to its
// transcript files (EPERM) when launched through Electron-as-node.
function resolveNodeExecutable({ env = process.env, platform = process.platform, execPath = process.execPath } = {}) {
  const override = env.DSH_HOST_CLAUDE_NODE
  if (override && fs.existsSync(override)) return override
  const exe = platform === 'win32' ? 'node.exe' : 'node'
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, exe)
    if (isFile(candidate) && path.resolve(candidate) !== path.resolve(execPath)) return candidate
  }
  return execPath
}

function hasDesktopApp({ platform, env, home, applicationDirs }) {
  if (platform === 'darwin') {
    return applicationDirs.some(root =>
      isFile(path.join(root, 'Claude.app', 'Contents', 'MacOS', 'Claude')))
  }
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const root = path.join(local, 'AnthropicClaude')
  if (isFile(path.join(root, 'claude.exe')) || isFile(path.join(local, 'Programs', 'Claude', 'Claude.exe')) ||
      (env.ProgramFiles && isFile(path.join(env.ProgramFiles, 'Claude', 'Claude.exe')))) return true
  try {
    return fs.readdirSync(root, { withFileTypes: true }).some(entry => entry.isDirectory() &&
      /^app-\d+(?:\.\d+)+$/.test(entry.name) && isFile(path.join(root, entry.name, 'claude.exe')))
  } catch {
    return false
  }
}

function createClaudeDesktopRuntime({ platform = process.platform, env = process.env, home = os.homedir(),
  applicationDirs = ['/Applications', path.join(home, 'Applications')], run = promisify(execFile), launch = spawn } = {}) {
  const options = { platform, env, home, applicationDirs }
  const launching = new Set()

  // A desktop index is useful even without an executable (e.g. MSIX). Being
  // able to request a GUI launch, read history and send a turn are independent.
  function claudeDesktopInstalled() {
    return ['darwin', 'win32'].includes(platform) && (hasDesktopApp(options) ||
      claudeDesktopRoots(options).some(root => {
        try { return fs.lstatSync(root).isDirectory() } catch { return false }
      }))
  }

  async function supportsText(binary) {
    try {
      const { stdout } = await run(binary, ['--help'], { cwd: home, env, shell: false, windowsHide: true, timeout: 5000 })
      const flags = new Set([...stdout.matchAll(/^\s*(?:-\w,\s*)?(--[\w-]+)(?:\s|$)/gm)].map(match => match[1]))
      return ['--resume', '--print', '--output-format', '--safe-mode', '--tools', '--strict-mcp-config',
        '--disable-slash-commands', '--permission-prompts'].every(flag => flags.has(flag))
    } catch { return false }
  }

  async function claudeDesktopIntegration({ adapter = false } = {}) {
    const installed = claudeDesktopInstalled()
    const read = { installed, mode: 'read', binary: '' }
    if (!installed || env.DSH_HOST_CLAUDE === '0') return read
    const binary = resolveClaudeExecutable(options)
    if (adapter) return binary ? { installed, mode: 'acp', binary } : read
    if (binary && await supportsText(binary)) return { installed, mode: 'text', binary }
    if (platform === 'win32' && !env.CLAUDE_CODE_EXECUTABLE) {
      for (const candidate of desktopCliCandidates(options)) {
        if (candidate !== binary && await signedDesktopCli(candidate, env, run) && await supportsText(candidate)) {
          return { installed, mode: 'text', binary: candidate }
        }
      }
    }
    return read
  }

  async function probe() {
    if (platform !== 'darwin' && platform !== 'win32') return { reason: '仅支持在 macOS 或 Windows 上打开 Claude 桌面端。' }
    if (!hasDesktopApp(options)) return { reason: '未检测到本机 Claude 桌面端，请安装后重试。' }
    const binary = resolveClaudeExecutable(options)
    if (!binary || !path.isAbsolute(binary)) return { reason: '未检测到本机 Claude Code CLI，请安装后重试。' }
    try {
      const { stdout } = await run(binary, ['--help'], { cwd: home, env, shell: false, windowsHide: true, timeout: 5000 })
      if (/^\s*(?:-\w,\s*)?--desktop(?:\s|$)/m.test(stdout) && /^\s*(?:-\w,\s*)?--resume(?:\s|$)/m.test(stdout)) {
        return { binary }
      }
      return { reason: '此版本的 Claude Code CLI 不支持在桌面端恢复指定会话，请更新 CLI。' }
    } catch {
      return { reason: '无法检查本机 Claude Code CLI 的桌面恢复能力。' }
    }
  }

  async function claudeDesktopStatus() {
    const { reason } = await probe()
    return reason ? { available: false, reason } : { available: true }
  }

  // Only the native process can opt in, after confirming a live Desktop grant.
  // Any record for this ID, even an ambiguous or archived one, rules out import.
  async function alreadyOnDesktop(nativeId) {
    try {
      for await (const { file } of claudeDesktopIndexes(options, { strict: true })) {
        const snapshot = await readClaudeIndex(file, 1024 * 1024)
        if (!snapshot) throw new Error('Unstable index')
        if (snapshot.row?.cliSessionId === nativeId) return true
      }
      return false
    } catch {
      throw new Error('暂时无法核对 Claude 桌面端记录，请刷新列表后再试。')
    }
  }

  async function resumeClaudeDesktop(nativeId, cwd, stillCurrent = () => true, { checkDesktopIndex = false } = {}) {
    if (launching.has(nativeId)) throw new Error('正在请求打开此 Claude 会话。')
    launching.add(nativeId)
    try {
      const version = await claudeTranscriptVersion(nativeId, cwd, options)
      if (!version) throw new Error('无法核对本机 Claude Code 会话与原项目目录，请在桌面端手动确认。')
      const { binary, reason } = await probe()
      if (!binary) throw new Error(reason)
      if (!stillCurrent()) throw new Error('会话状态已变化，请重新确认。')
      if (checkDesktopIndex && await alreadyOnDesktop(nativeId)) {
        throw new Error('这条会话已有桌面记录，请刷新列表并核对原来的 Code 标签页。')
      }
      if (await hasClaudeWriter(nativeId, options).catch(() => true) ||
          await claudeTranscriptVersion(nativeId, cwd, options) !== version || !stillCurrent()) {
        throw new Error('无法确认原 Claude 窗口已释放会话，请先在原窗口结束本轮并关闭会话。')
      }
      // Only launch the same CLI we probed. Successful exit acknowledges the
      // request, not that the desktop UI is now on the expected conversation.
      const failed = new Error('Claude Code 未能打开桌面端，请在原项目中手动恢复该会话。')
      let child
      try {
        child = launch(binary, ['--desktop', '--resume', nativeId], {
          cwd, env, shell: false, windowsHide: true, stdio: 'ignore',
        })
      } catch { throw failed }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.unref()
          reject(new Error('尚未收到 Claude Code 的确认，请先检查桌面端是否已打开该会话。'))
        }, 15_000)
        child.once('error', () => { clearTimeout(timer); reject(failed) })
        child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(failed) })
      })
    } finally {
      launching.delete(nativeId)
    }
  }
  return { claudeDesktopInstalled, claudeDesktopIntegration, claudeDesktopStatus, resumeClaudeDesktop }
}

module.exports = { resolveClaudeExecutable, resolveNodeExecutable, createClaudeDesktopRuntime, ...createClaudeDesktopRuntime() }
