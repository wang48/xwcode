// Only inert message text is retained by the background preview cache. Keep
// tools, inline images, permissions and interactive questions on the normal
// foreground path. In particular, do not stringify a whole image to measure it.
function previewMessage(item) {
  if (!['userMessage', 'agentMessage'].includes(item?.type) || typeof item.id !== 'string' || item.id.length > 256) return
  let text = item.text ?? item.content ?? item.input
  if (Array.isArray(text)) {
    const parts = []
    let left = 8193
    for (const block of text.slice(0, 256)) {
      if (left <= 0) break
      const value = typeof block === 'string' ? block : block?.text ?? block?.content
      if (typeof value !== 'string') continue
      parts.push(value.slice(0, left))
      left -= parts.at(-1).length + 1
    }
    text = parts.join('\n')
  }
  if (typeof text !== 'string' || !text.length) return
  return {type:item.type, id:item.id, createdAt:item.createdAt, phase:item.phase,
    text:text.slice(0, 8192).replace(/data:[^\s)<>]+/gi, '[内嵌数据]') + (text.length > 8192 ? '…' : '')}
}

// The Web client asks for two turns while waiting for a large foreground
// download. Keep only detached, inert text for that transfer. Do not retain
// slices of the original JSON or reference native tool/image/error objects.
export function transferHistoryTail(thread) {
  if (!Array.isArray(thread.turns) || !thread.turns.length) return
  const turns = []
  let remaining = 48 * 1024
  for (const turn of thread.turns.slice(-2).reverse()) {
    if (typeof turn?.id !== 'string' || turn.id.length > 256 || turn.error || !Array.isArray(turn.items)) return
    const items = []
    for (const raw of turn.items.slice(-32).reverse()) {
      const item = previewMessage(raw)
      if (!item) continue
      if (!Number.isFinite(item.createdAt)) delete item.createdAt
      if (item.phase !== 'commentary' && item.phase !== 'final_answer') delete item.phase
      const encoded = JSON.stringify(item)
      remaining -= Buffer.byteLength(encoded)
      if (remaining < 0) break
      items.push(JSON.parse(encoded))
    }
    const {id, status, startedAt, completedAt, durationMs} = turn
    if (typeof status !== 'string' || status.length > 64 ||
        [startedAt, completedAt, durationMs].some(value => value != null && !Number.isFinite(value))) return
    turns.push({id, status, startedAt, completedAt, durationMs, items: items.reverse()})
  }
  return {turns: turns.reverse(), hasMoreTurns: thread.turns.length > 2}
}

// A sidebar preview should never walk an entire history or start a native turn.
// The caller first checks the thread against the current workspace authority.
export async function nativeHistoryTail(domain, threadId, maxTurns) {
  const page = await domain.callUpstream('thread/turns/list', {
    threadId, limit: maxTurns, sortDirection: 'desc', itemsView: 'summary',
  })
  if (!Array.isArray(page?.data) || page.data.length > maxTurns || !page.data.every(turn => typeof turn?.id === 'string' && turn.id.length)) return
  // A single long agent turn can contain thousands of tools. Full turn pages
  // materialize them all even at limit=1. Read at most one item page per turn.
  const turns = []
  for (const turn of [...page.data].reverse()) {
    let items = turn.items
    if (turn.itemsView !== 'full') {
      const result = await domain.callUpstream('thread/items/list', {threadId, turnId: turn.id, limit: 32, sortDirection: 'desc'})
      if (!Array.isArray(result?.data) || result.data.length > 32) return
      items = result.data.map(row => row?.item).reverse()
    }
    if (!Array.isArray(items)) return
    turns.push({...turn, items: items.slice(-32).map(previewMessage).filter(Boolean)})
  }
  return {turns, hasMoreTurns: Boolean(page.nextCursor)}
}

// The desktop index can be newer than the standalone app-server (or be the
// only available source). Read turns and items in one transaction. Refuse an
// oversized preview so the foreground's normal paged/transfer path can run.
export function indexedHistoryTail(db, threadId, maxTurns) {
  db.exec('BEGIN')
  const turnPage = `SELECT turn_id AS id, status, started_at AS startedAt,
    completed_at AS completedAt, duration_ms AS durationMs,
    CASE WHEN octet_length(error_json) <= 16384 THEN error_json END AS error_json
    FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT ?`
  const typedItems = db.prepare("SELECT 1 FROM pragma_table_info('thread_items') WHERE name = 'item_type'").get()
  const messageFilter = typedItems ? "item_type IN ('userMessage','agentMessage') AND " : ''
  const itemPage = `SELECT item_id, CASE WHEN ${messageFilter}octet_length(item_json) <= ? THEN item_json END AS body
    FROM thread_items WHERE thread_id = ? AND turn_id = ? ORDER BY rollout_ordinal DESC LIMIT 32`
  // A legacy schema without paging indexes would sort/scan the whole journal
  // for every unopened chat. Leave those histories to an explicit open.
  const plan = [...db.prepare('EXPLAIN QUERY PLAN ' + turnPage).all(threadId, maxTurns + 1),
    ...db.prepare('EXPLAIN QUERY PLAN ' + itemPage).all(0, threadId, '')]
  if (plan.some(row => /\bSCAN\b|TEMP B-TREE/i.test(row.detail))) return
  const rows = db.prepare(turnPage).all(threadId, maxTurns + 1)
  if (!rows.length) return
  const items = db.prepare(itemPage)
  const turns = []
  let bytesLeft = 256 * 1024
  for (const { error_json, ...row } of rows.slice(0, maxTurns)) {
    const turn = { ...row, error: error_json ? JSON.parse(error_json) : null, items: [] }
    for (const item of items.iterate(bytesLeft, threadId, row.id)) {
      if (typeof item.body !== 'string') continue
      bytesLeft -= Buffer.byteLength(item.body)
      if (bytesLeft < 0) return
      const parsed = JSON.parse(item.body)
      if (parsed?.id !== item.item_id || typeof parsed.type !== 'string') return
      const message = previewMessage(parsed)
      if (message) turn.items.push(message)
    }
    turn.items.reverse()
    turns.push(turn)
  }
  if (turns.some(turn => turn.error || turn.items.length)) return { turns: turns.reverse(), hasMoreTurns: rows.length > maxTurns }
}
