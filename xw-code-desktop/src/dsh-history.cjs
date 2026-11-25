const fs = require('node:fs/promises')
const path = require('node:path')
const { zstdDecompress } = require('node:zlib')
const decompress = require('node:util').promisify(zstdDecompress)
const filenames = ['session.v4.jsonl.zstd', 'session.jsonl.zstd']

async function directories(root) {
  return (await fs.readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory())
}

async function catalog(root) {
  const sessions = []
  let workspaces
  try { workspaces = await directories(root) } catch (error) {
    if (error.code === 'ENOENT') return sessions
    throw error
  }
  for (const workspace of workspaces) {
    const folder = path.join(root, workspace.name)
    for (const dir of await directories(folder)) {
      for (const name of filenames) {
        const id = path.join(workspace.name, dir.name, name)
        const stat = await fs.lstat(path.join(root, id)).catch(() => null)
        if (!stat?.isFile()) continue
        sessions.push({ id, workspace: workspace.name, session: dir.name, updated: stat.mtimeMs })
        break
      }
    }
  }
  return sessions.sort((left, right) => right.updated - left.updated)
}

async function history(root, id, previousVersion) {
  const match = (await catalog(root)).find(item => item.id === id)
  if (!match) throw new Error('会话不存在，请刷新列表。')
  const file = path.join(root, match.id)
  if (path.relative(await fs.realpath(root), await fs.realpath(file)) !== match.id) throw new Error('会话路径已变更。')
  const stat = await fs.stat(file)
  const version = stat.size + ':' + stat.mtimeMs
  if (previousVersion === version) return null
  if (stat.size > 128 * 1024 * 1024) throw new Error('会话文件超过 128 MiB，暂不支持打开。')
  const data = await fs.readFile(file)
  let title = match.session
  const messages = []
  let sessionId
  let cwd
  let characters = 0
  let completedTurns = 0
  for (let offset = 0; offset < data.length;) {
    const frame = await decompress(data.subarray(offset), { info: true, maxOutputLength: 32 * 1024 * 1024 })
    if (!frame.engine.bytesWritten) throw new Error('无法解析会话压缩帧。')
    offset += frame.engine.bytesWritten
    for (const line of frame.buffer.toString('utf8').split('\n')) {
      if (!line.trim()) continue
      const row = JSON.parse(line)
      if (row.type === 'turn/end') completedTurns++
      if (row.type === 'session' && row.id === match.session) {
        sessionId = row.id
        cwd = row.cwd
      }
      if (row.type === 'session/title' && typeof row.data?.title === 'string') title = row.data.title
      const role = row.type === 'user/message' ? '用户' : row.type === 'assistant/message' ? '助手' : null
      if (!role) continue
      const content = (row.data?.message ?? row.data)?.content
      const text = typeof content === 'string' ? content : Array.isArray(content)
        ? content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : ''
      if (!text) continue
      characters += text.length
      if (characters > 8_000_000) throw new Error('会话文本过大，暂不支持完整显示。')
      messages.push({ role, text })
    }
  }
  return { title, messages, sessionId, cwd, version, completedTurns }
}
module.exports = { catalog, history }
