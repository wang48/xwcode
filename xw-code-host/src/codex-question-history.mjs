// Desktop asynchronous questions are historical assistant items. Never turn
// these records into pending server requests or forward their private metadata.
function questionsOf(item) {
  if (item?.type !== 'agentMessage' || (item.delivery != null && item.delivery !== 'async') ||
      !Array.isArray(item.questions) || !item.questions.length || item.questions.length > 16) return
  const result = []
  for (const q of item.questions) {
    if (typeof q?.title !== 'string' || !q.title.trim() || q.title.length > 8192) return
    if (q.options != null && (!Array.isArray(q.options) || q.options.length > 32 ||
        !q.options.every(option => typeof option === 'string' && option.length <= 2048))) return
    const key = q.questionItemId ?? q.id
    const question = { title: q.title, options: q.options ?? null }
    if (typeof key === 'string' && key.trim() && key.length <= 512) question.questionItemId = key
    result.push(question)
  }
  return result
}

// One index lookup on the already authorized thread. Desktop-only writes can
// advance this cursor without changing the CLI preview or its rollout file.
export function desktopRevisionStatement(db) {
  try {
    return db.prepare(`SELECT updated_at_ordinal AS revision
      FROM thread_items INDEXED BY idx_thread_items_updated_page
      WHERE thread_id = ? ORDER BY updated_at_ordinal DESC LIMIT 1`)
  } catch { /* Legacy indexes do not have an item update cursor. */ }
}

export function desktopHistoryRevision(db, threadId) {
  const revision = desktopRevisionStatement(db)?.get(threadId)?.revision
  if (Number.isSafeInteger(revision)) return String(revision)
}

/** Supplement only the turns returned by a successful authorized history read. */
export function restoreDesktopQuestions(db, thread) {
  if (!thread.turns?.length) return
  // Fail closed on older layouts without this index. Limit probes, visited
  // rows, and decoded JSON even if the user opens a very large old thread.
  db.exec('BEGIN')
  const scan = db.prepare(`
    SELECT item_id, CASE WHEN item_type = 'agentMessage' AND octet_length(item_json) <= 65536
      THEN CASE WHEN instr(item_json, '"questions"') > 0 THEN item_json END END AS candidate
    FROM thread_items INDEXED BY idx_thread_items_by_turn_page
    WHERE thread_id = ? AND turn_id = ? ORDER BY rollout_ordinal DESC LIMIT ?
  `)
  let remaining = 16384
  let bytesLeft = 1024 * 1024
  for (const turn of thread.turns.slice(-512).reverse()) {
    if (!remaining || bytesLeft <= 0) break
    if (typeof turn?.id !== 'string' || !Array.isArray(turn.items)) continue
    const native = new Map(turn.items.map((item, index) => [item?.id, index]))
    const additions = new Map()
    let patched
    let next = turn.items.length
    for (const row of scan.iterate(thread.id, turn.id, Math.min(4096, remaining))) {
      remaining--
      const index = native.get(row.item_id)
      if (index !== undefined) next = index
      if (!row.candidate) continue
      bytesLeft -= Buffer.byteLength(row.candidate)
      if (bytesLeft < 0) break
      let stored
      try { stored = JSON.parse(row.candidate) } catch { continue }
      if (stored?.delivery !== 'async') continue
      const questions = questionsOf(stored)
      if (!questions || stored.id !== row.item_id || typeof stored.id !== 'string') continue
      const restored = { type: 'agentMessage', id: stored.id, delivery: 'async', questions,
        text: typeof stored.text === 'string' ? stored.text : '' }
      if (stored.phase === 'final_answer' || stored.phase === 'commentary') restored.phase = stored.phase
      if (index !== undefined) {
        const original = turn.items[index]
        if (original.type === 'agentMessage' && !questionsOf(original)) {
          patched ??= [...turn.items]
          patched[index] = { ...restored, ...original, delivery: 'async', questions,
            text: original.text || restored.text, phase: original.phase ?? restored.phase }
        }
      } else {
        const group = additions.get(next) ?? []
        group.push(restored)
        additions.set(next, group)
      }
    }
    if (additions.size) {
      // The scan is newest-first. Splice from the end of the native array so
      // two adjacent missing questions and all known native items keep order.
      patched ??= [...turn.items]
      for (const [index, items] of [...additions].sort(([a], [b]) => b - a)) {
        patched.splice(index, 0, ...items.reverse())
      }
    }
    if (patched) turn.items = patched
  }
}

/** The native projection numbers turns from one; match both turn and item. */
export function pageQuestionItems(thread, page) {
  const byTurn = new Map()
  const owner = new Map()
  for (const { event } of page.records) {
    if (event.type !== 'assistant/message') continue
    const id = event.data.message?.id
    const turn = event.data.turn
    if (typeof id !== 'string' || !Number.isSafeInteger(turn) || turn < 1) continue
    owner.set(id, owner.has(id) && owner.get(id) !== turn ? null : turn)
    if (!byTurn.has(turn)) byTurn.set(turn, new Set())
    byTurn.get(turn).add(id)
  }
  const found = []
  for (const [number, ids] of byTurn) {
    for (const item of thread.turns[number - 1]?.items ?? []) {
      if (!ids.has(item.id) || owner.get(item.id) !== number) continue
      const questions = questionsOf(item)
      if (questions) found.push([item.id, questions])
    }
  }
  if (found.length) return Object.fromEntries(found)
}
