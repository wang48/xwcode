import { open, realpath } from 'node:fs/promises'
import { basename, relative, sep } from 'node:path'

const TAIL_BYTES = 1024 * 1024
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function lastSnapshot(text, startsAtBeginning) {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= (startsAtBeginning ? 0 : 1); i--) {
    const line = lines[i]
    if (!line.includes('"token_count"')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'event_msg' || record.payload?.type !== 'token_count') continue
    const info = record.payload.info
    const total = info?.total_token_usage
    if (!total || count(total.total_tokens) === undefined) continue
    // Return counters only. Rollouts also contain prompts, tool output and account metadata.
    return {
      total: {
        inputTokens: count(total.input_tokens), cachedInputTokens: count(total.cached_input_tokens),
        cacheWriteInputTokens: count(total.cache_write_input_tokens), outputTokens: count(total.output_tokens),
        totalTokens: total.total_tokens,
      },
      last: { totalTokens: count(info.last_token_usage?.total_tokens) },
      modelContextWindow: count(info.model_context_window),
    }
  }
}

// The caller supplies metadata returned by readKnownThread after its workspace check.
export async function codexRolloutPath(threadId, rollout, home) {
  if (!uuid.test(threadId) || typeof rollout !== 'string') return
  const path = await realpath(rollout)
  const root = await realpath(home)
  const parts = relative(root, path).split(sep)
  if (!['sessions', 'archived_sessions'].includes(parts[0]) ||
      !basename(path).startsWith('rollout-') || !basename(path).endsWith('-' + threadId + '.jsonl')) return
  return path
}

export async function readCodexRolloutSnapshot(threadId, rollout, home, cache) {
  try {
    const path = await codexRolloutPath(threadId, rollout, home)
    if (!path) return
    const handle = await open(path, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) return
      const prev = cache.get(path)
      if (prev && prev.ino === stat.ino && prev.size === stat.size && prev.mtime === stat.mtimeMs) return prev.snapshot
      const appended = prev && prev.ino === stat.ino && prev.size < stat.size
      const start = Math.max(0, stat.size - TAIL_BYTES, appended ? prev.lastLineStart - 1 : 0)
      const buffer = Buffer.alloc(stat.size - start)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
      const bytes = buffer.subarray(0, bytesRead)
      const usage = lastSnapshot(bytes.toString('utf8'), start === 0) ?? (appended ? prev.snapshot.usage : undefined)
      const snapshot = { revision: [stat.ino, stat.size, stat.mtimeMs].join('-'), usage }
      const lastLineStart = start + bytes.lastIndexOf(10) + 1
      cache.delete(path)
      cache.set(path, { ino: stat.ino, mtime: stat.mtimeMs, size: start + bytesRead, lastLineStart, snapshot })
      if (cache.size > 32) cache.delete(cache.keys().next().value)
      return snapshot
    } finally { await handle.close() }
  } catch {
    // Ephemeral, archived/moved and older threads can have no accessible rollout.
    return undefined
  }
}
