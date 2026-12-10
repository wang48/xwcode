import { open } from 'node:fs/promises'
import { codexPermissionMode } from '@dsh-remote/client-core'
import { codexRolloutPath } from './codex-usage.mjs'

function modeInChunk(buffer, turnId) {
  for (const line of buffer.toString('utf8').split('\n')) {
    if (!line.includes('"turn_context"')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    const context = record.payload
    if (record.type === 'turn_context' && context?.turn_id === turnId) {
      return codexPermissionMode({sandbox:context.sandbox_policy, approvalPolicy:context.approval_policy,
        approvalsReviewer:context.approvals_reviewer})
    }
  }
}

// The state index stores the sandbox but omits the reviewer. The history index
// points directly to the turn, even when the rollout is hundreds of MB long.
export async function turnPermission(threadId, rollout, home, turn, cache) {
  if (!turn || !Number.isSafeInteger(turn.offset) || turn.offset < 0) return
  try {
    const path = await codexRolloutPath(threadId, rollout, home)
    if (!path) return
    const saved = cache.get(threadId)
    if (saved?.path === path && saved.turnId === turn.id && saved.offset === turn.offset) return saved.mode
    const handle = await open(path, 'r')
    try {
      const { size } = await handle.stat()
      const length = Math.min(1024 * 1024, size - turn.offset)
      if (length <= 0) return
      // Most turn contexts are in the first few lines. Only extend the read
      // when a large user message or attachment occupies that part of the log.
      const first = Buffer.alloc(Math.min(length, 32 * 1024))
      const initial = await handle.read(first, 0, first.length, turn.offset)
      const prefix = first.subarray(0, initial.bytesRead)
      let mode = modeInChunk(prefix, turn.id)
      if (!mode && prefix.length < length) {
        const extra = Buffer.alloc(length - prefix.length)
        const rest = await handle.read(extra, 0, extra.length, turn.offset + prefix.length)
        mode = modeInChunk(Buffer.concat([prefix, extra.subarray(0, rest.bytesRead)]), turn.id)
      }
      if (mode) {
        cache.set(threadId, { path, turnId:turn.id, offset:turn.offset, mode })
        if (cache.size > 64) cache.delete(cache.keys().next().value)
      }
      return mode
    } finally { await handle.close() }
  } catch { /* Older Codex releases may not persist an indexed rollout. */ }
}
