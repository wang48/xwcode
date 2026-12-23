const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { claudeTranscriptVersion, hasClaudeWriter } = require('./claude-native-session.cjs')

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
  return candidates.find(isFile) ?? ''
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

  async function resumeClaudeDesktop(nativeId, cwd, stillCurrent = () => true) {
    if (launching.has(nativeId)) throw new Error('正在请求打开此 Claude 会话。')
    launching.add(nativeId)
    try {
      const version = await claudeTranscriptVersion(nativeId, cwd, options)
      if (!version) throw new Error('无法核对本机 Claude Code 会话与原项目目录，请在桌面端手动确认。')
      const { binary, reason } = await probe()
      if (!binary) throw new Error(reason)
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
  return { claudeDesktopStatus, resumeClaudeDesktop }
}

module.exports = { resolveClaudeExecutable, resolveNodeExecutable, createClaudeDesktopRuntime, ...createClaudeDesktopRuntime() }
