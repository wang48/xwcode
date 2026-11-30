import { open, realpath } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { z } from 'zod'
import { CodexRemoteDomain as UpstreamDomain, codexBinaryCandidates } from '../vendor/ds-harness-remote/dist/codex/domain.js'
import { codexAppServerCandidates } from './util/proc.ts'
import { CodexAppServerClient } from '../vendor/ds-harness-remote/dist/codex/app-server.js'
import { CodexPeerBridge } from '../vendor/ds-harness-remote/dist/codex/peer-bridge.js'
import { SharedCodexAppServerClient } from './codex-shared-client.mjs'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { readCodexRolloutSnapshot } from './codex-usage.mjs'
import { isRpcUsageLimit } from './codex-usage-limit.mjs'

const clipboardName = /^codex-clipboard-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/i
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const id = z.string().min(1).max(256)
const writeControl = z.object({
  method: z.literal('dsh/threadWriteControl'),
  params: z.object({ threadId: id, action: z.enum(['acquire', 'release']), expectedTurnId: id.optional() }).strict(),
}).strict()
function clipboardPaths(thread) {
  const paths = new Map()
  for (const turn of thread?.turns ?? []) {
    for (const item of turn.items ?? []) {
      if (item.type !== 'userMessage' || !Array.isArray(item.content)) continue
      for (const block of item.content) {
        if (block.type === 'localImage' && typeof block.path === 'string' && clipboardName.test(basename(block.path))) {
          paths.set(basename(block.path), block.path)
        }
      }
    }
  }
  return paths
}

// Separate App Servers share the history index even when they cannot see
// one another's live turns. Only query IDs already authorized by the domain.
async function readCodexIndex(read, file = 'thread_history_1.sqlite') {
  let db
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const home = process.env.CODEX_HOME || join(homedir(), '.codex')
    db = new DatabaseSync(join(home, file), { readOnly:true })
    return read(db)
  } catch {
    // Older Codex and Node versions may have no compatible history index.
    return undefined
  } finally {
    db?.close()
  }
}

function latestTurnStatement(db) {
  const latest = ' FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1'
  try {
    return db.prepare('SELECT turn_id AS id, status, started_at AS startedAt, completed_at AS completedAt, duration_ms AS durationMs' + latest)
  } catch {
    return db.prepare('SELECT turn_id AS id, status' + latest)
  }
}

// Some desktop threads use indexed history. An older App Server may list the
// thread yet reject both its turn pages and the legacy includeTurns request.
// Read only the authorized thread and observe turns and items in one snapshot.
function indexedHistory(db, threadId) {
  db.exec('BEGIN')
  const sizes = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(body AS BLOB))), 0) AS bytes
    FROM (
      SELECT error_json AS body FROM thread_turns WHERE thread_id = ?
      UNION ALL SELECT item_json FROM thread_items WHERE thread_id = ?
      LIMIT 32001
    )
  `).get(threadId, threadId)
  if (!sizes.count || sizes.count > 32000 || sizes.bytes > 64 * 1024 * 1024) return
  const turns = new Map()
  for (const row of db.prepare(`
    SELECT turn_id AS id, status, started_at AS startedAt, completed_at AS completedAt,
           duration_ms AS durationMs, error_json FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal
  `).iterate(threadId)) {
    const { error_json, ...turn } = row
    turns.set(turn.id, { ...turn, error: error_json ? JSON.parse(error_json) : null, items: [] })
  }
  for (const row of db.prepare(`
    SELECT turn_id, item_id, item_json FROM thread_items WHERE thread_id = ? ORDER BY rollout_ordinal
  `).iterate(threadId)) {
    const turn = turns.get(row.turn_id)
    const item = JSON.parse(row.item_json)
    if (!turn || item?.id !== row.item_id || typeof item.type !== 'string') return
    turn.items.push(item)
  }
  const history = [...turns.values()]
  // A missing or not-yet-populated index must not erase a client's cached transcript.
  if (history.some(turn => turn.items.length || turn.error)) return history
}

function observedState(thread, recorded) {
  if (thread.status?.type === 'active') {
    const flags = thread.status.activeFlags ?? []
    if (flags.includes('waitingOnApproval')) return 'waitingApproval'
    if (flags.includes('waitingOnUserInput')) return 'waitingInput'
    return 'active'
  }
  if (thread.status?.type === 'idle' || thread.status?.type === 'systemError') return 'idle'
  const last = thread.turns?.at(-1)
  // An unloaded thread can report its peer's live turn as interrupted.
  // Compare identical turn IDs when history and its index are observed mid-write.
  const stored = last && recorded?.id !== last.id ? undefined : recorded
  const status = stored?.status ?? last?.status
  if (status === 'inProgress' || status === 'running') return 'active'
  if (status === 'completed' || status === 'failed' || (status === 'interrupted' && (stored || last?.completedAt != null))) return 'idle'
  return 'unknown'
}

// Web streams share the Host's single native subscription. Attach it only
// after the base bridge has authorized and registered this particular stream.
class WriteControlPeer extends CodexPeerBridge {
  async openStream(input) {
    const result = await super.openStream(input)
    if (!this.domain.sharedAppServer) return result
    try {
      await this.domain.observeSharedThread(result.threadId, this.context.connectionId)
      return result
    } catch (error) {
      super.closeStream({streamId:result.streamId})
      await this.domain.stopObservingSharedThread(result.threadId)
      throw error
    }
  }

  async closeStream(input) {
    const threadId = this.streams.get(input?.streamId)
    const result = super.closeStream(input)
    if (this.domain.sharedAppServer && threadId) await this.domain.stopObservingSharedThread(threadId)
    return result
  }
}

export class CodexRemoteDomain extends UpstreamDomain {
  #threads = new Map()
  #runningTurns = new Map()
  #releases = new Map()
  #resumedBy = new Map()
  #rejectedStarts = new WeakMap()
  #usageCache = new Map()
  #writeQueue = new Map()
  #verifiedIdleTurns = new Map()
  #emptyThreads = new Set()
  #observedThreads = new Set()
  #joiningThreads = new Set()

  constructor(config, logger, createAppServer, restartDelays) {
    const endpoint = process.env.XW_CODE_CODEX_ENDPOINT
    const tokenFile = process.env.XW_CODE_CODEX_TOKEN_FILE
    const shared = Boolean(endpoint || tokenFile)
    const factory = shared
      ? (_binary, log) => new SharedCodexAppServerClient(endpoint, tokenFile, log)
      : (binary, log) => new CodexAppServerClient(binary, log, command =>
        spawn(command, ['app-server', '-c', 'thread_unload_delay_secs=0'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }))
    super(config, logger, createAppServer ?? factory, restartDelays)
    this.sharedAppServer = shared
  }

  async startOnce() {
    await super.startOnce()
    // The configured service and Host can start in either order.
    if (this.sharedAppServer && this.state === 'unavailable' && this.unavailableCode === 'CODEX_SHARED_CONNECT_FAILED') {
      this.scheduleRestart()
    }
  }

  async launchAppServer() {
    if (this.sharedAppServer) return this.launchAppServerCandidate(undefined)
    const configured = this.config.binary
    const candidates = codexAppServerCandidates(configured, codexBinaryCandidates(configured))
    for (const binary of candidates) {
      try {
        await this.launchAppServerCandidate(binary)
        return
      } catch (error) {
        // Match the upstream retry policy: a launch failure may fall through,
        // but a signed-out account or a closed domain is conclusive.
        if (binary === candidates.at(-1) || (error instanceof RpcError &&
          ['CODEX_AUTH_REQUIRED', 'CODEX_CLOSED'].includes(error.code))) throw error
      }
    }
  }

  async handleInbound(message) {
    const { threadId, turn, status } = message.params ?? {}
    if (threadId && (['thread/closed','turn/started','turn/completed'].includes(message.method) ||
        (message.method === 'thread/status/changed' && status?.type !== 'active'))) this.#joiningThreads.delete(threadId)
    if (threadId && message.method === 'thread/closed') {
      this.#releases.get(threadId)?.closed(true)
      this.#emptyThreads.delete(threadId)
      this.#resumedBy.delete(threadId)
      this.#observedThreads.delete(threadId)
    }
    if (threadId && message.method === 'turn/started' && turn?.id) {
      this.#emptyThreads.delete(threadId)
      const active = this.#runningTurns.get(threadId)
      if (active && (!active.id || active.id === turn.id)) active.id = turn.id
      else this.#runningTurns.set(threadId, {id: turn.id})
      this.#verifiedIdleTurns.delete(threadId)
    }
    const active = this.#runningTurns.get(threadId)
    const activeId = active?.id
    const quotaTurn = message.method === 'error' && message.params?.willRetry === false &&
      isRpcUsageLimit(message.params.error) ? message.params.turnId : undefined
    // Some App Servers emit only a terminal error. Wait for the start reply
    // to identify its turn if the notification won the race with the reply.
    if (active && !activeId && typeof quotaTurn === 'string') active.pendingQuotaTurn = quotaTurn
    const quotaEnded = activeId && quotaTurn === activeId
    const terminal = activeId && ((message.method === 'turn/completed' && turn?.id === activeId)
      || quotaEnded
      || (message.method === 'thread/status/changed' && (status?.type === 'idle' || status?.type === 'systemError')))
    const owner = this.turnOwners.get(threadId)
    const publish = super.handleInbound(message)
    // Upstream clears ownership for any completion, even a late completion
    // from the rejected turn arriving during the user's next attempt.
    if (owner && activeId && message.method === 'turn/completed' && turn?.id && turn.id !== activeId)
      this.turnOwners.set(threadId, owner)
    if (terminal) {
      this.#runningTurns.delete(threadId)
      if (quotaEnded && owner && (!owner.turnId || owner.turnId === activeId)) this.turnOwners.delete(threadId)
      await this.releaseNativeWriter(threadId)
    }
    await publish
  }

  createPeer(context, publish) {
    const peer = new WriteControlPeer(this, context, publish, this.logger)
    this.peers.set(context.connectionId, peer)
    this.peerDeviceIds.set(context.connectionId, context.peerDeviceId)
    return peer
  }

  async #resumeWithLiveTurn(threadId, params, assertCurrent) {
    if (!this.sharedAppServer) return this.callUpstream('thread/resume', params)
    const server = this.appServer
    this.#joiningThreads.add(threadId)
    try {
      const result = await this.callUpstream('thread/resume', params)
      if (result?.thread?.id !== threadId) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex returned a different thread.')
      // A reconnect or a first send can precede the stream subscription.
      // Only use a live shared server's own turn ID after a successful resume.
      if (result.thread.status?.type === 'active' && !this.#runningTurns.has(threadId) && this.#joiningThreads.has(threadId)) {
        assertCurrent()
        const page = await this.callUpstream('thread/turns/list', {threadId, limit:1, sortDirection:'desc', itemsView:'summary'})
        const turn = page?.data?.[0]
        if (this.appServer === server && this.#joiningThreads.has(threadId) && turn?.status === 'inProgress' && turn.id && !this.#runningTurns.has(threadId)) {
          this.#runningTurns.set(threadId, {id:turn.id})
        }
      }
      return result
    } finally { this.#joiningThreads.delete(threadId) }
  }

  observeSharedThread(threadId, connectionId) {
    const assertCurrent = this.captureCallScope(connectionId)
    return this.#withWriter(threadId, async () => {
      assertCurrent()
      if (!this.hasSubscriber(threadId) || this.#observedThreads.has(threadId)) return
      const server = this.appServer
      await this.#releases.get(threadId)?.done
      assertCurrent()
      try {
        await this.#resumeWithLiveTurn(threadId, {threadId, excludeTurns:true}, assertCurrent)
        if (this.appServer === server) {
          this.#observedThreads.add(threadId)
        }
      } catch (error) {
        // A separately launched desktop may own this thread; its persisted
        // history is still readable. Host-created first drafts are already live.
        if (!['CODEX_THREAD_BUSY','CODEX_THREAD_UNMATERIALIZED'].includes(error.code)) throw error
      }
      assertCurrent()
    })
  }

  stopObservingSharedThread(threadId) {
    return this.#withWriter(threadId, async () => {
      if (this.hasSubscriber(threadId) || !this.#observedThreads.delete(threadId)) return
      await this.releaseNativeWriter(threadId)
    })
  }

  async handleServerRequest(message) {
    // Other native subscribers can receive the same approval. An observing
    // Host must leave decisions on their turns to the originating client.
    if (this.sharedAppServer && !this.#runningTurns.get(message.params?.threadId)?.peerDeviceId) return
    return super.handleServerRequest(message)
  }

  async releaseNativeWriter(threadId) {
    if (this.#runningTurns.has(threadId) || this.turnOwners.has(threadId) || this.#emptyThreads.has(threadId)) return false
    if (this.sharedAppServer && this.#observedThreads.has(threadId) && this.hasSubscriber(threadId)) {
      this.#resumedBy.delete(threadId)
      return true
    }
    const previous = this.#releases.get(threadId)
    if (previous) return previous.done
    // Remote observers subscribe to the Host bridge, independently of the
    // native writer subscription. Never unload an unfinished or waiting turn.
    let closed
    const unloaded = new Promise(resolve => { closed = resolve })
    const release = { closed }
    this.#releases.set(threadId, release)
    const timer = setTimeout(() => closed(false), 2500)
    release.done = this.appServer.call('thread/unsubscribe', { threadId }).then(async response => {
      // The ack can precede teardown: resuming before thread/closed may return
      // a stale loaded session that disappears just before the next turn/start.
      if (response?.status === 'unsubscribed') return this.sharedAppServer || unloaded
      return response?.status === 'notLoaded' || response?.status === 'notSubscribed'
    }).catch(() => { this.logger.warn('Could not release the idle Codex thread'); return false })
    try { return await release.done } finally {
      clearTimeout(timer)
      if (this.#releases.get(threadId) === release) this.#releases.delete(threadId)
    }
  }

  async disposeAppServer(server) {
    if (server === this.appServer) {
      this.#runningTurns.clear()
      for (const release of this.#releases.values()) release.closed()
      this.#releases.clear()
      this.#resumedBy.clear()
      this.#verifiedIdleTurns.clear()
      this.#emptyThreads.clear()
      this.#observedThreads.clear()
    }
    return super.disposeAppServer(server)
  }

  async detachPeer(connectionId) {
    const detach = super.detachPeer(connectionId)
    const releases = []
    if (this.sharedAppServer && !this.closed) {
      for (const threadId of this.#observedThreads) {
        if (!this.hasSubscriber(threadId)) releases.push(this.stopObservingSharedThread(threadId))
      }
    }
    await Promise.all([detach, ...releases])
  }

  async callUpstream(method, params) {
    const id = params?.threadId
    const owner = method === 'turn/start' ? this.turnOwners.get(id) : undefined
    // The upstream connection lease disappears when a phone sleeps. Keep the
    // authenticated device for this turn so only that device may stop it later.
    const active = owner ? {peerDeviceId: owner.peerDeviceId, id: undefined} : undefined
    if (active) {
      if (this.#runningTurns.has(id)) throw new RpcError('CODEX_THREAD_BUSY', 'The Codex turn is still running.')
      this.#runningTurns.set(id, active)
    }
    let attempt
    if (owner && this.#resumedBy.get(id)?.connectionId === owner.connectionId) {
      attempt = {connectionId: owner.connectionId, peerDeviceId: owner.peerDeviceId}
      this.#resumedBy.set(id, attempt)
    }
    try {
      const result = await super.callUpstream(method, params)
      if (active && result?.turn?.id) {
        active.id = result.turn.id
        this.#emptyThreads.delete(id)
      }
      return result
    } catch (error) {
      if (active && !active.id && this.#runningTurns.get(id) === active) this.#runningTurns.delete(id)
      // This point is reached only after the domain authorized the workspace,
      // validated the request and claimed the writer for this connection.
      if (attempt && (error.code === 'CODEX_UPSTREAM_ERROR' || error.code === 'CODEX_USAGE_LIMIT_EXCEEDED')) this.#rejectedStarts.set(error, attempt)
      throw error
    }
  }

  async #withWriter(threadId, fn) {
    const previous = this.#writeQueue.get(threadId)
    const pending = (previous ?? Promise.resolve()).then(fn)
    const settled = pending.catch(() => {})
    this.#writeQueue.set(threadId, settled)
    try { return await pending } finally {
      if (this.#writeQueue.get(threadId) === settled) this.#writeQueue.delete(threadId)
    }
  }

  #control(connectionId, threadId, thread) {
    const device = this.peerDeviceIds.get(connectionId)
    const turn = this.#runningTurns.get(threadId)
    if (turn) return device && turn.id && turn.peerDeviceId === device
      ? { canRelease: true, turnId: turn.id } : { canRelease: false }
    const canRelease = Boolean(device && this.#resumedBy.get(threadId)?.peerDeviceId === device &&
      thread?.status?.type === 'idle' && !this.turnOwners.has(threadId) && !this.#emptyThreads.has(threadId))
    return { canRelease }
  }

  // Use the authority-checked native metadata and an actual native resume.
  // A historical inProgress row alone cannot prove a live writer still exists.
  async #changeWriter(connectionId, { threadId, action, expectedTurnId }, assertCurrent) {
    await this.#releases.get(threadId)?.done
    assertCurrent()
    const {thread, cwd} = await this.readKnownThread(threadId)
    assertCurrent()
    const active = this.#runningTurns.get(threadId)
    const indexed = await readCodexIndex(db => latestTurnStatement(db).get(threadId))
    assertCurrent()
    // A terminal notification can be missed during reconnection. Require the
    // same finished turn in the journal and no pending approval before recovery.
    if (active?.id && active === this.#runningTurns.get(threadId) && thread.status?.type !== 'active' &&
        indexed?.id === active.id && indexed.completedAt != null && ['completed','interrupted','failed'].includes(indexed.status) &&
        ![...this.approvals.values()].some(approval => approval.threadId === threadId)) {
      this.#runningTurns.delete(threadId)
      if (this.turnOwners.get(threadId)?.turnId === active.id) this.turnOwners.delete(threadId)
    }
    const control = this.#control(connectionId, threadId, thread)
    if (this.#runningTurns.has(threadId) || this.turnOwners.has(threadId) || thread.status?.type === 'active') {
      if (action === 'release' && expectedTurnId && control.canRelease && expectedTurnId === control.turnId) {
        await this.callUpstream('turn/interrupt', { threadId, turnId: expectedTurnId })
        return { status: 'stopping', canRelease: false }
      }
      return { status: 'busy', ...control }
    }
    if (action === 'release') {
      // An obsolete confirmation must never act on a newer turn or draft.
      if (expectedTurnId) throw new RpcError('CODEX_CONTROL_CHANGED', '这一轮已结束。请按当前会话状态重新操作。')
      if (this.#emptyThreads.has(threadId)) throw new RpcError('CODEX_THREAD_UNMATERIALIZED', '请先发送第一条消息，再将会话交还给 Codex。')
      if (thread.status?.type === 'notLoaded') return { status: 'released', canRelease: false }
      if (!control.canRelease) return { status: 'busy', canRelease: false }
      if (!await this.releaseNativeWriter(threadId)) throw new RpcError('CODEX_THREAD_BUSY', 'Codex has not confirmed release of the idle thread.')
      return { status: 'released', canRelease: false }
    }
    if (this.#emptyThreads.has(threadId) && thread.status?.type === 'idle') return { status: 'ready', canRelease: false }
    let resumed
    try {
      resumed = await this.#resumeWithLiveTurn(threadId, { threadId, ...(cwd && {cwd}), excludeTurns: true }, assertCurrent)
    } catch (error) {
      if (error.code === 'CODEX_THREAD_BUSY') return { status: 'external', canRelease: false }
      // A Host-created first draft already lives in our App Server and would
      // be lost if unsubscribed before its first message creates the rollout.
      if (thread.status?.type === 'idle' && (error.code === 'CODEX_THREAD_UNMATERIALIZED' ||
          (error.code === 'CODEX_UPSTREAM_ERROR' && error.message.includes('not persisted yet')))) {
        return {status: 'ready', canRelease: false}
      }
      throw error
    }
    if (resumed?.thread?.id !== threadId) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex returned a different thread.')
    if (this.sharedAppServer && this.hasSubscriber(threadId)) this.#observedThreads.add(threadId)
    if (resumed.thread.status?.type === 'active' || this.#runningTurns.has(threadId) || this.turnOwners.has(threadId)) {
      return {status: 'busy', ...this.#control(connectionId, threadId)}
    }
    // If the subsequent unsubscribe fails, its owner can still retry release.
    this.#resumedBy.set(threadId, {connectionId, peerDeviceId:this.peerDeviceIds.get(connectionId)})
    if (resumed.thread.status?.type === 'idle' && ['inProgress', 'running'].includes(indexed?.status)) {
      this.#verifiedIdleTurns.set(threadId, indexed.id)
      if (this.#verifiedIdleTurns.size > 128) this.#verifiedIdleTurns.delete(this.#verifiedIdleTurns.keys().next().value)
    }
    if (!await this.releaseNativeWriter(threadId)) throw new RpcError('CODEX_THREAD_BUSY', 'Codex has not confirmed release of the idle thread.')
    return { status: 'ready', canRelease: false }
  }

  async call(connectionId, input) {
    if (input?.method !== 'dsh/threadWriteControl') return super.call(connectionId, input)
    const parsed = writeControl.safeParse(input)
    if (!parsed.success) throw new RpcError('INVALID_MESSAGE', 'The Codex write-control request is invalid.')
    if (!this.peers.has(connectionId) || !this.peerDeviceIds.get(connectionId)) {
      throw new RpcError('CODEX_THREAD_NOT_ALLOWED', 'This connection is no longer available.')
    }
    const assertCurrent = this.captureCallScope(connectionId)
    const params = parsed.data.params
    const result = await this.#withWriter(params.threadId, () => this.#changeWriter(connectionId, params, assertCurrent))
    assertCurrent()
    return result
  }

  #checkedRecord(threadId, record) {
    if (record && this.#verifiedIdleTurns.get(threadId) === record.id && ['running','inProgress'].includes(record.status)) {
      return {...record, status: 'interrupted'}
    }
    return record
  }

  async readThreadForHistory(connectionId, threadId) {
    try {
      return await super.readThreadForHistory(connectionId, threadId)
    } catch (error) {
      if (!['CODEX_UPSTREAM_ERROR', 'CODEX_INVALID_RESPONSE', 'METHOD_NOT_FOUND', 'METHOD_NOT_ALLOWED',
        'CODEX_USAGE_LIMIT_EXCEEDED', 'CODEX_THREAD_BUSY', 'CODEX_REQUEST_TIMEOUT'].includes(error.code)) throw error
      const assertCurrent = this.captureCallScope(connectionId)
      const { thread } = await this.readKnownThread(threadId)
      assertCurrent()
      const turns = await readCodexIndex(db => indexedHistory(db, threadId))
      assertCurrent()
      if (!turns) throw error
      return { ...thread, turns }
    }
  }

  async callInternal(connectionId, call, assertCurrent) {
    if (['turn/start', 'turn/interrupt', 'turn/steer', 'thread/resume', 'thread/unsubscribe'].includes(call.method)) {
      return this.#withWriter(call.params.threadId, async () => {
        assertCurrent()
        if (this.sharedAppServer && call.method === 'thread/unsubscribe') {
          const {threadId} = call.params
          await this.readKnownThread(threadId)
          assertCurrent()
          this.peers.get(connectionId)?.removeThreadSubscriptions(threadId)
          if (!this.hasSubscriber(threadId) && this.#observedThreads.delete(threadId)) {
            await this.releaseNativeWriter(threadId)
          }
          return {status:'unsubscribed'}
        }
        const active = this.#runningTurns.get(call.params.threadId)
        if (active && call.method.startsWith('turn/') && active.peerDeviceId !== this.peerDeviceIds.get(connectionId)) {
          throw new RpcError('CODEX_TURN_OWNED', 'Another Remote device owns this turn.')
        }
        return this.#callInternal(connectionId, call, assertCurrent)
      })
    }
    return this.#callInternal(connectionId, call, assertCurrent)
  }

  async #callInternal(connectionId, call, assertCurrent) {
    const { attachmentId, threadId } = call.params
    if (call.method === 'turn/start' || call.method === 'thread/resume') {
      const release = this.#releases.get(threadId)
      if (release) { await release.done; assertCurrent() }
    }
    if (call.method === 'thread/list') {
      const result = await super.callInternal(connectionId, call, assertCurrent)
      const unloaded = result.data.filter(thread => thread.status?.type === 'notLoaded')
      if (unloaded.length) await readCodexIndex(db => {
        const latest = latestTurnStatement(db)
        for (const thread of unloaded) {
          if (observedState(thread, this.#checkedRecord(thread.id, latest.get(thread.id))) === 'active') thread.status = { type: 'active', activeFlags: [] }
        }
      })
      assertCurrent()
      return result
    }
    if (call.method === 'thread/read' && !call.params.includeTurns) {
      // Opening a subscription only needs metadata. readKnownThread checks
      // the current workspace authority and can obtain this from thread/list
      // on versions that refuse a direct read of a stored thread.
      const { thread } = await this.readKnownThread(threadId)
      const recorded = thread.status?.type === 'notLoaded' ? this.#checkedRecord(threadId, await readCodexIndex(db => latestTurnStatement(db).get(threadId))) : undefined
      // The list fallback has no path. Resolve it by the already authorized ID.
      const rollout = thread.path ?? await readCodexIndex(db =>
        db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(threadId)?.rollout_path, 'state_5.sqlite')
      const snapshot = await readCodexRolloutSnapshot(threadId, rollout, process.env.CODEX_HOME || join(homedir(), '.codex'), this.#usageCache)
      assertCurrent()
      return { thread: { ...thread, turns: [] }, observedState: observedState(thread, recorded), observedTurnId: recorded?.id,
        writeControl: this.#control(connectionId, threadId, thread), ...(snapshot && { historyRevision: snapshot.revision }),
        ...(snapshot?.usage && { tokenUsage: snapshot.usage }) }
    }
    if (call.method !== 'dsh/sessionAttachment' || !attachmentId.startsWith('clipboard:')) {
      let result
      if (call.method === 'turn/start') {
        try {
          result = await super.callInternal(connectionId, call, assertCurrent)
          const active = this.#runningTurns.get(threadId)
          const id = result?.turn?.id
          if (active && id && active.id === id && (active.pendingQuotaTurn === id || isRpcUsageLimit(result.turn.error))) {
            this.#runningTurns.delete(threadId)
            if (this.turnOwners.get(threadId)?.turnId === id) this.turnOwners.delete(threadId)
            await this.releaseNativeWriter(threadId)
          }
        } catch (error) {
          // A rejected start may leave a successful resume's idle writer open.
          // An unmaterialized first draft cannot be resumed after an unload.
          const attempt = this.#rejectedStarts.get(error)
          if (attempt && this.#resumedBy.get(threadId) === attempt) {
            await this.releaseNativeWriter(threadId)
          }
          throw error
        }
      } else {
        result = await super.callInternal(connectionId, call, assertCurrent)
      }
      if (call.method === 'thread/start' && result.thread?.id) {
        this.#emptyThreads.add(result.thread.id)
        this.#resumedBy.set(result.thread.id, {connectionId, peerDeviceId:this.peerDeviceIds.get(connectionId)})
      }
      // An idempotent resume on an unmaterialized thread can return only the
      // metadata fallback. It cannot prove this connection acquired a writer.
      if (call.method === 'thread/resume' && result.thread?.id === threadId &&
          (typeof result.model === 'string' || (call.params.permissionPreset && result.thread.status?.type === 'idle'))) {
        this.#resumedBy.set(threadId, {connectionId, peerDeviceId:this.peerDeviceIds.get(connectionId)})
        if (this.sharedAppServer && this.hasSubscriber(threadId)) this.#observedThreads.add(threadId)
      }
      if (call.method === 'thread/fork' && result.thread?.id && result.thread.turns?.length) {
        await this.releaseNativeWriter(result.thread.id)
        assertCurrent()
      }
      if (call.method === 'dsh/sessionHistory') {
        const recorded = this.#checkedRecord(threadId, await readCodexIndex(db => latestTurnStatement(db).get(threadId)))
        assertCurrent()
        if (result.activeTurnId && this.#verifiedIdleTurns.get(threadId) === result.activeTurnId && !this.#runningTurns.has(threadId)) delete result.activeTurnId
        result.observedState = result.activeTurnId ? 'active' : observedState({}, recorded)
      }
      if (call.method === 'thread/read' && call.params.includeTurns && result.thread?.id === threadId) {
        const last = result.thread.turns?.at(-1)
        const recorded = result.thread.status?.type === 'notLoaded' ? this.#checkedRecord(threadId, await readCodexIndex(db => latestTurnStatement(db).get(threadId))) : undefined
        assertCurrent()
        result.observedState = observedState(result.thread, recorded)
        if (last && recorded?.id === last.id) {
          result.externalTurnStatus = recorded.status
          if (last.status === 'interrupted' && last.completedAt == null) {
            last.status = recorded.status
            last.startedAt ??= recorded.startedAt
            last.completedAt ??= recorded.completedAt
            last.durationMs ??= recorded.durationMs
          }
        }
        result.permissionPreset = this.permissionPresets.get(threadId) ?? null
        this.#threads.delete(threadId)
        this.#threads.set(threadId, clipboardPaths(result.thread))
        if (this.#threads.size > 8) this.#threads.delete(this.#threads.keys().next().value)
      }
      return result
    }
    assertCurrent()
    const name = attachmentId.slice('clipboard:'.length)
    const unavailable = () => new RpcError('CODEX_ATTACHMENT_NOT_FOUND', '此会话的剪贴板原图不可用。')
    if (!clipboardName.test(name)) throw unavailable()
    // Resolve only a typed attachment from the workspace-authorized thread.
    await this.readKnownThread(threadId)
    const paths = this.#threads.get(threadId) ?? clipboardPaths(await this.readThreadForHistory(connectionId, threadId))
    assertCurrent()
    const source = paths.get(name)
    if (!source) throw unavailable()
    const file = await realpath(source).catch(() => null)
    if (!file || basename(file) !== name || dirname(file) !== await realpath(tmpdir())) throw unavailable()
    const handle = await open(file, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw unavailable()
      const data = await handle.readFile()
      if (!data.subarray(0, 8).equals(pngHeader)) throw unavailable()
      return { data: data.toString('base64') }
    } finally { await handle.close() }
  }
}
