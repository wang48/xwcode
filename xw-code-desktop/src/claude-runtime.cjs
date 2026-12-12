const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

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
  if (override && fs.existsSync(override)) return override
  const exe = platform === 'win32' ? 'claude.exe' : 'claude'
  const npmBinary = path.join('node_modules', '@anthropic-ai', 'claude-code', 'bin', exe)
  const candidates = []
  for (const dir of (env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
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

module.exports = { resolveClaudeExecutable, resolveNodeExecutable }
