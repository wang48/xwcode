import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { claudeDesktopIndexes, claudeTranscript, hasClaudeWriter, isLocalClaudeRecord,
  isNativeClaudeId, readClaudeIndex } from '../../xw-code-desktop/src/claude-native-session.cjs'

// The desktop's local_<uuid> is a sidebar identifier. Only the native index
// can associate it with a CLI session, never a title or timestamp.
async function eachIndex(options, visit, onUnreadable) {
  const entries = claudeDesktopIndexes(options, { onUnreadable })
  await Promise.all(Array.from({ length: 4 }, async () => {
    for await (const ref of entries) await visit(ref)
  }))
}

async function metadata(ref, skipVersion) {
  const snapshot = await readClaudeIndex(ref.file, 1024 * 1024, skipVersion).catch(() => null)
  if (snapshot === undefined) return // unchanged during a window recheck
  if (!snapshot) return { reason: 'unreadable' }
  const row = snapshot.row
  if (!isNativeClaudeId(row?.cliSessionId)) return { reason: 'identity' }
  const sessionId = row.cliSessionId
  if (row.sessionId !== ref.localId) return { sessionId, reason: 'identity' }
  // Older Code indexes have no discriminator. Legacy Cowork and exported
  // Chat records can carry a local ID and a matching project as well.
  const code = Object.hasOwn(row, 'recordKind') ? row.recordKind === 'ccd'
    : typeof row.processName !== 'string' && typeof row.sourceSessionDir !== 'string'
  if (!code || row.isArchived || row.archived || !isLocalClaudeRecord(row) || row.sshConnection ||
      row.sshRemoteTranscriptPath || row.wslConfig || row.remoteEnvironmentId || row.movedToCloud) {
    return { sessionId, reason: 'excluded' }
  }
  // Desktop may be previewing an import or a different branch of this UUID.
  // Never follow a staging path or expose the old transcript through ACP.
  // Only a rewind Desktop can restore for this session changes its active tail.
  const rewind = row.pendingRewind
  if (row.stagedTranscriptPath || (row.importedFrom && row.resumeConfirmed !== true) ||
      (rewind?.cliSessionId === sessionId && isNativeClaudeId(rewind.forkPoint) && typeof rewind.at === 'number')) {
    return { sessionId, reason: 'pending' }
  }
  // Do not fall back to the parent repository when a specific worktree is recorded.
  const cwd = row.worktreePath ?? row.worktree?.path ?? row.cwd
  if (typeof row.cwd !== 'string' || !row.cwd || typeof cwd !== 'string' || !cwd) return { sessionId, reason: 'project' }
  const title = typeof row.title === 'string' && row.title.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 240)
  // Desktop 20.3155.1 persists an open local turn and interrupted approvals
  // independently of the CLI process marker. Only the original app clears them.
  const interrupted = row.interruptedByQuitAt != null &&
    (row.interruptedAwaitingPerson === true || row.interruptedAtPermissionsCard === true)
  const busy = !!(row.turnOpenAt != null || interrupted || row.isRunning || row.isProcessing || row.hasPendingPermission ||
    ['running', 'processing', 'waitingApproval', 'waitingInput'].includes(row.status))
  return { sessionId, cwd, title: title || '', busy, ref, version: snapshot.version }
}

function unavailable() {
  return new RpcError('ACP_WORKSPACE_UNAVAILABLE', 'Cannot verify the original Claude Desktop project and session.')
}

export class ClaudeDesktopCatalog {
  #rows = new Map()
  #versions = new Map()
  #pending
  #checked = 0
  #report
  constructor(options, report) {
    this.options = options
    this.#report = report
  }

  async #scan() {
    const rows = new Map(), versions = new Map()
    const rejected = new Set()
    const note = reason => rejected.add(reason)
    await eachIndex(this.options, async ref => {
      const record = await metadata(ref)
      if (record?.reason) note(record.reason)
      if (!record?.sessionId) return
      if (record.version) versions.set(ref.file, record.version)
      const { sessionId, cwd } = record
      const local = cwd && await claudeTranscript(sessionId, cwd, this.options, false, note)
      const prior = rows.get(sessionId)
      if (!local || prior === null || (prior && prior.cwd !== cwd)) {
        if (prior || (prior === null && local)) note('conflict')
        rows.set(sessionId, null)
        return
      }
      // Keep every matching sidebar entry, regardless of which title we show.
      const refs = prior?.refs ?? []
      refs.push(ref)
      // Prefer a named tab. Resolve ties independently of filesystem read order.
      if (!prior || (record.title && !prior.title) ||
          (Boolean(record.title) === Boolean(prior.title) && ref.file < prior.ref.file)) {
        rows.set(sessionId, { ...record, refs, updatedAt: new Date(local.mtimeMs).toISOString() })
      }
    }, () => note('unreadable'))
    this.#versions = versions
    // Keep tombstones for stale sessionCwds. Losing a verified mapping must not
    // turn an already open Desktop row into a generic, writable ACP row.
    for (const id of this.#rows.keys()) if (!rows.has(id)) rows.set(id, null)
    this.#rows = rows
    this.#checked = Date.now()
    if (this.#report) {
      let count = 0
      for (const row of rows.values()) if (row) count++
      // A pending window can also conflict with a normal tab for the same UUID.
      const reason = ['pending', 'conflict', 'mismatch', 'history', 'project', 'identity', 'unreadable', 'excluded']
        .find(key => rejected.has(key)) ?? 'empty'
      this.#report(count ? { count } : { count, reason })
    }
    return rows
  }

  #refresh() {
    return this.#pending ??= this.#scan().finally(() => { this.#pending = undefined })
  }

  async merge(page, { cwd, cursor }) {
    if (!Array.isArray(page?.sessions)) throw unavailable()
    const refresh = (!cwd && !cursor) || Date.now() - this.#checked > 2000
    const index = refresh || this.#pending ? await this.#refresh() : this.#rows
    const sessions = page.sessions.filter(item => !index.has(item?.sessionId) &&
      !item?.sessionId?.startsWith?.('local_') && isLocalClaudeRecord(item))
    if (!cursor) for (const row of index.values()) {
      if (!row || (cwd && row.cwd !== cwd)) continue
      const { sessionId, cwd: project, title, updatedAt } = row
      sessions.push({ sessionId, cwd: project, title: title || 'Claude Code 会话', updatedAt })
    }
    return { ...page, sessions }
  }

  has(id) { return this.#rows.has(id) }
  matches(id, cwd) { return !!cwd && this.#rows.get(id)?.cwd === cwd }

  // A second window can appear between catalog polls without a CLI process
  // marker. Inspect new or changed indexes, never other projects' transcripts.
  async #sessionWindows(id, listed = []) {
    const versions = this.#versions
    const refs = new Map(listed.map(ref => [ref.file, ref]))
    await eachIndex(this.options, async ref => {
      if (refs.has(ref.file)) return
      const row = await metadata(ref, versions.get(ref.file))
      if (row?.sessionId === id) refs.set(ref.file, ref)
    })
    return [...refs.values()]
  }

  // Foreground history can arrive before the sidebar refresh. The gateway
  // caches a phone-created session's cwd and won't necessarily list it again.
  async hasForHistory(id) {
    if (this.#pending) await this.#pending
    if (!this.has(id) && (await this.#sessionWindows(id)).length) {
      await this.#refresh()
      // Never replay a just-observed but now unverified tab through ACP.
      if (!this.has(id)) throw unavailable()
    }
    return this.has(id)
  }

  async verifyAcpWriter(id, cwd) {
    if (this.has(id)) return this.verify(id, cwd, true)
    // A previously CLI-only selection can acquire its first Code tab. Require
    // a fresh catalog before allowing ACP to use the newly mapped session.
    if ((await this.#sessionWindows(id)).length || this.has(id)) throw unavailable()
  }

  async verify(id, cwd, writing = false) {
    // Foreground history and sidebar discovery run concurrently. If a scan adds
    // a window for the same project, re-read once with all its mappings. Never
    // retry a write or fall back to a snapshot that failed verification.
    const attempts = writing ? 1 : 2
    for (let attempt = 0; attempt < attempts; attempt++) {
      const known = this.#rows.get(id)
      if (!known || known.cwd !== cwd) throw unavailable()
      const local = await claudeTranscript(id, cwd, this.options, true)
      if (!local) throw unavailable()
      // A newly opened tab may be changing the branch while we read the file.
      // Check all windows before returning history as well as before writing.
      const refs = await this.#sessionWindows(id, known.refs)
      let busy = false
      for (const ref of refs) {
        const row = await metadata(ref)
        if (row?.sessionId !== id || row.cwd !== cwd) throw unavailable()
        busy ||= row.busy
      }
      if (writing && (busy || await hasClaudeWriter(id, this.options).catch(() => true))) {
        throw new RpcError('session/writer-held', 'The original Claude session is in use.')
      }
      if (!writing && this.#pending) await this.#pending
      const current = this.#rows.get(id)
      if (!current || current.cwd !== cwd) throw unavailable()
      if (known === current) return local
      const files = new Set(known.refs.map(ref => ref.file))
      if (current.refs.every(ref => files.has(ref.file))) return local
    }
    throw unavailable()
  }

  async history(id, cwd) {
    const { rows, truncated } = await this.verify(id, cwd)
    // Walk the latest main branch only. Tool results, background notifications,
    // hidden context and private model state are not user conversation text.
    const chain = new Map()
    let leaf
    for (const row of rows) {
      if (row?.uuid) chain.set(row.uuid, row)
      if (row?.type === 'user' || row?.type === 'assistant') leaf = row
    }
    const messages = []
    if (leaf?.uuid && Object.hasOwn(leaf, 'parentUuid')) {
      while (leaf && chain.delete(leaf.uuid)) {
        messages.push(leaf)
        leaf = chain.get(leaf.parentUuid)
      }
      messages.reverse()
    } else for (const row of rows) messages.push(row)
    const events = []
    let bytes = 0
    for (const row of messages) {
      if (!['user', 'assistant'].includes(row?.type) || row.isMeta || row.isCompactSummary || row.isVisibleInTranscriptOnly) continue
      const body = row.message.content
      const text = typeof body === 'string' ? body : Array.isArray(body)
        ? body.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : ''
      if (!text.trim()) continue
      bytes += Buffer.byteLength(text)
      if (bytes > 6 * 1024 * 1024 || events.length >= 10000) throw new RpcError('ACP_HISTORY_TOO_LARGE', 'Claude history exceeds the transfer limit.')
      events.push({ type: row.type === 'user' ? 'user_message' : 'agent_message',
        id: `claude-history:${id}:${row.uuid || events.length}`, time: Date.parse(row.timestamp) || 0, text })
    }
    if (truncated && !events.length) throw new RpcError('ACP_HISTORY_TOO_LARGE', 'No complete recent Claude messages.')
    return events
  }
}
