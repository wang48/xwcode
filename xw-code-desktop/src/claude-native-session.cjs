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

// Electron's appData may point at XW's preview profile. Use only the OS roots
// for Claude's Code tab, never a peer-supplied directory or the Cowork store.
function claudeDesktopRoots({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const roots = new Set()
  if (platform === 'darwin') roots.add(path.join(home, 'Library', 'Application Support'))
  if (platform === 'win32') {
    // Claude-3p can keep active Code tabs in Local alongside older Roaming indexes.
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    roots.add(env.APPDATA || path.join(home, 'AppData', 'Roaming'))
    roots.add(local)
    roots.add(path.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming'))
  }
  return [...roots].filter(root => path.isAbsolute(root)).flatMap(root =>
    ['Claude', 'Claude-3p'].map(name => path.join(root, name, 'claude-code-sessions')))
}

// The Host catalog and the final local launch check must use the same roots
// and filename rules. Never walk arbitrary projects or follow profile links.
async function* claudeDesktopIndexes(options, { strict = false, onUnreadable } = {}) {
  async function children(directory) {
    try {
      if (await fs.realpath(directory) !== directory) {
        onUnreadable?.()
        return []
      }
      return await fs.readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error.code !== 'ENOENT') {
        if (strict) throw error
        onUnreadable?.()
      }
      return []
    }
  }
  for (const root of claudeDesktopRoots(options)) for (const account of await children(root)) {
    if (!account.isDirectory() || !isNativeClaudeId(account.name)) continue
    const parent = path.join(root, account.name)
    for (const org of await children(parent)) {
      if (!org.isDirectory() || !isNativeClaudeId(org.name)) continue
      const directory = path.join(parent, org.name)
      for (const entry of await children(directory)) {
        if (!entry.isFile() || !entry.name.startsWith('local_') || !entry.name.endsWith('.json') ||
            !isNativeClaudeId(entry.name.slice(6, -5))) continue
        yield { file: path.join(directory, entry.name), localId: entry.name.slice(0, -5) }
      }
    }
  }
}

function isLocalClaudeRecord(row) {
  return !!row && !row.isSidechain && !row.agentId && !row.isRemote && !row.remoteSessionId &&
    !row.isCloud && !row.cloudSessionId && !row.sshHost && !row.sshConfig && !row.sshConnectionId &&
    !row.isSsh && !row.isSSH && !row.isCowork && !row.remoteHost &&
    ![row.entrypoint, row.sessionType, row.environmentType, row.source].some(value =>
      typeof value === 'string' && /(?:^|[-_:/])(ssh|cloud|remote|cowork|chat|subagent)(?:$|[-_:/])/i.test(value))
}

function fileVersion(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':')
}

// Check the path and the opened object. In particular a renamed symlink or a
// directory of the same name must not grant access to arbitrary local files.
async function withFile(file, read) {
  if (await fs.realpath(file) !== file) return false
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || await fs.realpath(file) !== file) return false
    const result = await read(handle, stat)
    return fileVersion(await fs.stat(file)) === fileVersion(stat) ? result : false
  } finally {
    await handle.close()
  }
}

async function readRange(handle, start, size) {
  const buffer = Buffer.alloc(size)
  const { bytesRead } = await handle.read(buffer, 0, size, start)
  if (bytesRead !== size) throw new Error('Incomplete Claude record.')
  return buffer.toString('utf8')
}

async function readClaudeIndex(file, limit, skipVersion) {
  // Unchanged entries for other conversations cannot add a new window to this one.
  if (skipVersion && fileVersion(await fs.lstat(file)) === skipVersion) return
  return withFile(file, async (handle, stat) => stat.size <= limit && ({
    row: JSON.parse(await readRange(handle, 0, stat.size)), version: fileVersion(stat),
  }))
}

// Never derive a workspace from an encoded directory (those names collide).
// Directory listings only need the first main-thread identity, not the chat.
async function claudeTranscript(id, cwd, options, includeHistory = false, onRejected) {
  const reject = reason => { onRejected?.(reason); return false }
  if (!isNativeClaudeId(id) || typeof cwd !== 'string' || !path.isAbsolute(cwd) ||
      cwd.length > 4096 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(cwd) ||
      (process.platform === 'win32' && !/^[A-Za-z]:\\/.test(cwd))) return reject('project')
  let missing = 'project'
  try {
    if (await fs.realpath(cwd) !== cwd || !(await fs.stat(cwd)).isDirectory()) return reject('project')
    missing = 'history'
    const profile = await fs.realpath(configDir(options))
    const project = cwd.replace(/[^a-z0-9]/gi, '-')
    const file = path.join(profile, 'projects', project, id + '.jsonl')
    const snapshot = await withFile(file, async (handle, stat) => {
      const matches = row => row.sessionId === id && row.cwd === cwd && row.message?.role === row.type && isLocalClaudeRecord(row)
      const message = row => row?.type === 'user' || row?.type === 'assistant'
      let valid = false
      for (const limit of [16384, 1024 * 1024]) {
        const prefix = await readRange(handle, 0, Math.min(limit, stat.size))
        const lines = prefix.split('\n')
        if (stat.size > limit) lines.pop()
        for (const line of lines) {
          if (!line.trim()) continue
          const row = JSON.parse(line)
          if (!message(row)) continue
          if (!matches(row)) return false
          valid = true
        }
        if (valid || stat.size <= limit) break
      }
      if (!valid) return false
      const result = { version: fileVersion(stat), mtimeMs: stat.mtimeMs }
      if (!includeHistory) return result
      const start = Math.max(0, stat.size - 8 * 1024 * 1024)
      const lines = (await readRange(handle, start, stat.size - start)).split('\n')
      if (start) lines.shift()
      const rows = []
      for (const line of lines) {
        if (!line.trim()) continue
        const row = JSON.parse(line)
        if (message(row) && !matches(row)) return false
        rows.push(row)
      }
      return { ...result, rows, truncated: start > 0 }
    })
    return snapshot || reject('mismatch')
  } catch (error) {
    return reject(error instanceof SyntaxError ? 'mismatch' : missing)
  }
}

async function claudeTranscriptVersion(id, cwd, options) {
  return (await claudeTranscript(id, cwd, options))?.version || false
}

// Best effort: not every CLI version publishes process markers. Signal 0 probes
// liveness without signalling or terminating the application. A marker does
// not tell us whether an open writer is waiting for approval, so don't steal it.
async function hasClaudeWriter(id, options) {
  let directory, entries
  try {
    directory = path.join(await fs.realpath(configDir(options)), 'sessions')
    if (await fs.realpath(directory) !== directory) return true
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^[1-9]\d{0,9}\.json$/.test(entry.name)) continue
    let marker
    try {
      marker = (await readClaudeIndex(path.join(directory, entry.name), 64 * 1024))?.row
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

module.exports = { isNativeClaudeId, claudeDesktopRoots, claudeDesktopIndexes, isLocalClaudeRecord, readClaudeIndex, claudeTranscript, claudeTranscriptVersion, hasClaudeWriter }
