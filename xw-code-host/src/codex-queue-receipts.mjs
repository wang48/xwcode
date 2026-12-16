import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'

// Codex can consume a queued message before its RPC response reaches the Host.
// Claim the id on disk before dispatch, including across concurrent Host processes.
export async function withQueueReceipts(directory, operation) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(directory, 'codex-queue-receipts.sqlite'))
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY, digest TEXT NOT NULL, accepted INTEGER NOT NULL, created INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS submissions_created ON submissions(created)`)
    return operation(db)
  } finally {
    db.close()
  }
}

export function submissionHash(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

// Claim before choosing a route: after reconnecting, a retry might see an idle
// thread even though the same message already ran in the original window.
export async function submitWithReceipt(directory, key, digest, route, recover) {
  const run = operation => withQueueReceipts(directory, operation)
  const existing = await run(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS input_receipts (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT, created INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS input_receipts_created ON input_receipts(created)`)
    db.prepare('DELETE FROM input_receipts WHERE created < ?').run(Date.now() - 90 * 86400_000)
    const old = db.prepare('SELECT digest, result FROM input_receipts WHERE id=?')
    const previous = old.get(key)
    if (previous) return previous
    if (db.prepare('SELECT count(*) AS n FROM input_receipts').get().n >= 100000) {
      throw new RpcError('RATE_LIMITED', '发送记录已满，请稍后再试。')
    }
    const claim = db.prepare('INSERT OR IGNORE INTO input_receipts VALUES(?,?,NULL,?)').run(key, digest, Date.now())
    return claim.changes ? null : old.get(key)
  })
  const uncertain = () => new RpcError('CODEX_SUBMIT_UNCONFIRMED', '尚未确认是否送达，请先核对原会话中的消息。')
  if (existing) {
    if (existing.digest !== digest) throw new RpcError('REQUEST_CONFLICT', '同一消息标识已用于其他输入。')
    if (existing.result !== null) return JSON.parse(existing.result)
    // Never rerun route here. A previous dispatch may already have executed.
    const recovered = await recover?.()
    if (!recovered) throw uncertain()
    await run(db => db.prepare('UPDATE input_receipts SET result=? WHERE id=? AND digest=? AND result IS NULL')
      .run(JSON.stringify(recovered), key, digest))
    return recovered
  }
  let dispatched = false
  try {
    const result = await route(() => { dispatched = true })
    await run(db => db.prepare('UPDATE input_receipts SET result=? WHERE id=?').run(JSON.stringify(result), key))
    return result
  } catch (error) {
    if (dispatched && !['CODEX_USAGE_LIMIT_EXCEEDED','CODEX_THREAD_BUSY','CODEX_TURN_OWNED','CODEX_THREAD_NOT_ALLOWED',
      'CODEX_INPUT_WAITING','CODEX_QUEUE_UNAVAILABLE','INVALID_MESSAGE'].includes(error.code)) throw uncertain()
    await run(db => db.prepare('DELETE FROM input_receipts WHERE id=? AND result IS NULL').run(key))
    throw error
  }
}
