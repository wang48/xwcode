const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function isNativeClaudeId(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
}

function configDir({ env = process.env, home = os.homedir() } = {}) {
  const dir = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')
  if (!path.isAbsolute(dir)) throw new Error('Invalid Claude configuration directory.')
  return dir
}

// Only inspect regular files under the local Claude profile. Never accept a
// transcript path from a peer, scan other projects or follow project symlinks.
async function readPrefix(file, limit) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return { text: '' }
    const buffer = Buffer.alloc(Math.min(limit, stat.size))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return { text: buffer.toString('utf8', 0, bytesRead), version: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':') }
  } finally {
    await handle.close()
  }
}

async function claudeTranscriptVersion(id, cwd, options) {
  if (!isNativeClaudeId(id) || typeof cwd !== 'string' || !path.isAbsolute(cwd) ||
      cwd.length > 4096 || /[\0\r\n]/.test(cwd) || (process.platform === 'win32' && !/^[A-Za-z]:\\/.test(cwd))) return false
  try {
    if (await fs.realpath(cwd) !== cwd || !(await fs.stat(cwd)).isDirectory()) return false
    const profile = await fs.realpath(configDir(options))
    const project = cwd.replace(/[^a-z0-9]/gi, '-')
    const file = path.join(profile, 'projects', project, id + '.jsonl')
    if (await fs.realpath(file) !== file) return false
    // Encoded directory names can collide. Require a main-thread message with
    // the original session ID and exact workspace, not just an index/title row.
    const { text, version } = await readPrefix(file, 1024 * 1024)
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const row = JSON.parse(line)
      if (row?.type !== 'user' && row?.type !== 'assistant') continue
      if (row.sessionId !== id || row.cwd !== cwd || row.message?.role !== row.type ||
          row.isSidechain || row.agentId || row.isRemote || row.remoteSessionId ||
          /^(?:ssh|cloud|remote|cowork|chat)$/i.test(row.entrypoint)) return false
      return version
    }
  } catch { /* Missing, incomplete or unfamiliar local metadata: do not guess. */ }
  return false
}

// Best effort: not every CLI version publishes process markers. Signal 0 probes
// liveness without signalling or terminating the application. A marker does
// not tell us whether an open writer is waiting for approval, so don't steal it.
async function hasClaudeWriter(id, options) {
  const directory = path.join(configDir(options), 'sessions')
  let entries
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^[1-9]\d{0,9}\.json$/.test(entry.name)) continue
    let marker
    try {
      const { text } = await readPrefix(path.join(directory, entry.name), 64 * 1024)
      marker = JSON.parse(text)
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) continue
      throw error
    }
    if (marker?.sessionId !== id || !Number.isSafeInteger(marker.pid) || `${marker.pid}.json` !== entry.name) continue
    try {
      process.kill(marker.pid, 0)
      return true
    } catch (error) {
      if (error.code !== 'ESRCH') return true
    }
  }
  return false
}

module.exports = { isNativeClaudeId, claudeTranscriptVersion, hasClaudeWriter }
