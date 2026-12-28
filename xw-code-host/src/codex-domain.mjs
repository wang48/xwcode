import { open, realpath } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { z } from 'zod'
import {
  MAX_CODEX_CLIPBOARD_BYTES, codexClipboardMediaType, codexImageMediaType, codexPermissionMode, projectCodexHistoryView,
} from '@dsh-remote/client-core'
import { CodexRemoteDomain as UpstreamDomain, codexBinaryCandidates } from '../vendor/ds-harness-remote/dist/codex/domain.js'
import { codexAppServerCandidates } from './util/proc.ts'
import { StdioCodexAppServerClient } from './codex-stdio-client.mjs'
import { CodexTransferPeer } from './codex-transfer-peer.mjs'
import { parseCodexCall } from '../vendor/ds-harness-remote/dist/codex/method-policy.js'
import { paginateCodexNativeHistory, projectCodexNativeHistory } from '../vendor/ds-harness-remote/dist/codex/virtual-history.js'
import { normalizeTime } from '../vendor/ds-harness-remote/dist/codex/virtual-values.js'
import { SharedCodexAppServerClient } from './codex-shared-client.mjs'
import { indexedHistoryTail, nativeHistoryTail } from './codex-history-tail.mjs'
import { desktopHistoryRevision, desktopRevisionStatement, pageQuestionItems, restoreDesktopQuestions } from './codex-question-history.mjs'
import { CodexQuestions } from './codex-questions.mjs'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { readCodexRolloutSnapshot } from './codex-usage.mjs'
import { turnPermission } from './codex-turn-permission.mjs'
import { rateLimitsRequest, readCodexRateLimits } from './account-quota.mjs'
import { isRpcUsageLimit } from './codex-usage-limit.mjs'
import { submissionHash, submitWithReceipt, withQueueReceipts } from './codex-queue-receipts.mjs'
import {
  confirmQueueSteer, editThreadQueue, findSteerConfirmation, forgetQueueSteer, nativeQueueInput, queueInputDigest,
  queueItemDigest, queuePreview, queueRequest,
  readThreadQueue, rememberQueueSteer, steerableInput,
} from './codex-thread-queue.mjs'

const id = z.string().min(1).max(256)
const serviceTier = z.string().trim().min(1).max(128).nullable()
const tieredStartEnvelope = z.object({method: z.literal('turn/start'), params: z.unknown()}).strict()
const transientWakeFailures = new Set([
  'CODEX_APP_SERVER_EXITED', 'CODEX_BINARY_UNAVAILABLE', 'CODEX_INITIALIZE_FAILED',
  'CODEX_REQUEST_TIMEOUT', 'CODEX_START_FAILED', 'CODEX_UNAVAILABLE',
])

// The pinned Remote plugin predates service tiers. Keep its input, model,
// permission and attachment checks for both submit and direct turn starts.
function parseTurnStart(params) {
  if (!params || !Object.hasOwn(params, 'serviceTier')) return parseCodexCall('turn/start', params)
  const {serviceTier: tier, ...rest} = params
  const parsed = serviceTier.safeParse(tier)
  if (!parsed.success) throw new RpcError('INVALID_MESSAGE', '无效的 Codex 服务层级。')
  const call = parseCodexCall('turn/start', rest)
  return {method: call.method, params: {...call.params, serviceTier: parsed.data}}
}
const threadControlRequest = z.discriminatedUnion('method', [
  z.object({method:z.literal('thread/goal/get'), params:z.object({threadId:id}).strict()}).strict(),
  z.object({method:z.literal('thread/goal/set'), params:z.object({
    threadId:id, objective:z.string().trim().min(1).max(32000),
    model:z.string().min(1).max(128).optional(),
    effort:z.enum(['none','minimal','low','medium','high','xhigh','max','ultra']).optional(),
    serviceTier:serviceTier.optional(),
  }).strict()}).strict(),
  z.object({method:z.literal('thread/resume'), params:z.object({threadId:id, permissionPreset:z.literal('auto-review')}).strict()}).strict(),
])
const historyTailRequest = z.object({
  method: z.literal('dsh/threadHistoryTail'),
  params: z.object({ threadId: id, maxTurns: z.number().int().min(1).max(4), indexedOnly:z.literal(true).optional() }).strict(),
}).strict()
const displayHistoryVersion = 1
const displayHistoryRequest = z.object({
  method: z.literal('dsh/threadDisplayHistory'),
  params: z.object({threadId:id, version:z.literal(displayHistoryVersion),
    ifItemsRevision:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict(),
}).strict()

// Some app servers have no reliable journal revision. After a fresh authorized
// read, compare exactly what the client would see (including images, order,
// timing, errors and tool state). Never keep a copy of the previous transcript.
function displayItemsRevision(view) {
  if (view.running || view.awaitingSync || view.observedState !== 'idle') return
  let characters = 0
  for (const item of view.items) {
    characters += item.text?.length ?? 0
    if (characters >= 1024 * 1024) break
  }
  if (characters < 1024 * 1024) return
  const digest = createHash('sha256')
  // JSON strings cannot contain a literal newline. Serialize just one row at
  // a time, so computing the revision doesn't allocate another whole reply.
  for (const item of view.items) digest.update(JSON.stringify(item)).update('\n')
  return digest.digest('hex')
}

const idleClaimMs = 90_000
// Another App Server's unfinished journal row can survive a crash indefinitely.
// Recent activity is only a display hint. Native active/waiting states have no age limit.
const externalActivityWindowMs = 10 * 60_000
const writeControl = z.object({
  method: z.literal('dsh/threadWriteControl'),
  params: z.object({ threadId: id, action: z.enum(['acquire', 'release', 'takeover']), expectedTurnId: id.optional() }).strict(),
}).strict()
const externalQueue = z.object({
  method: z.literal('dsh/queueExternalTurn'),
  params: z.object({
    threadId: id,
    clientUserMessageId: z.string().uuid(),
    input: z.unknown(),
  }).strict(),
}).strict()
function clipboardPaths(thread) {
  const paths = new Map()
  for (const turn of thread?.turns ?? []) {
    for (const item of turn.items ?? []) {
      if (item.type !== 'userMessage' || !Array.isArray(item.content)) continue
      for (const block of item.content) {
        if (block.type === 'localImage' && typeof block.path === 'string' && codexClipboardMediaType(basename(block.path))) {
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

function latestTurnStatement(db, indexedOnly = false) {
  const latest = ' FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1'
  if (indexedOnly && db.prepare('EXPLAIN QUERY PLAN SELECT turn_id' + latest).all('').some(row =>
    /\bSCAN\b|TEMP B-TREE/i.test(row.detail))) return
  try {
    return db.prepare('SELECT turn_id AS id, status, started_at AS startedAt, completed_at AS completedAt, duration_ms AS durationMs' + latest)
  } catch {
    return db.prepare('SELECT turn_id AS id, status' + latest)
  }
}

function indexedCatalog(db, rows) {
  db.exec('BEGIN')
  const cursor = desktopRevisionStatement(db)
  const revisions = cursor && rows.map(([id]) => cursor.get(id)?.revision)
  let latest
  try { latest = latestTurnStatement(db, true) }
  catch { /* Older databases may contain only the item cursor. */ }
  const turns = latest && rows.map(([id, unloaded]) => unloaded ? latest.get(id) : undefined)
  return {revisions, turns}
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

function isOpenTurn(status) {
  return status === 'inProgress' || status === 'running'
}

function hasTerminalTurn(turn) {
  return turn?.status === 'completed' || turn?.status === 'failed' ||
    (turn?.status === 'interrupted' && turn.completedAt != null)
}

function reconcileStoredTurn(thread, recorded) {
  const last = thread.turns?.at(-1)
  if (!last || last.id !== recorded?.id || thread.status?.type !== 'notLoaded' || hasTerminalTurn(last)) return
  if ((last.status === 'interrupted' && last.completedAt == null) || (isOpenTurn(last.status) && !isOpenTurn(recorded.status))) {
    last.status = recorded.status
    last.startedAt ??= recorded.startedAt
    last.completedAt ??= recorded.completedAt
    last.durationMs ??= recorded.durationMs
  }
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
  if (hasTerminalTurn(last)) return 'idle'
  const status = stored?.status ?? last?.status
  if (isOpenTurn(status)) {
    const lastActivity = Math.max(normalizeTime(thread.updatedAt), normalizeTime(stored?.startedAt), normalizeTime(last?.startedAt))
    const age = Date.now() - lastActivity
    return lastActivity && age >= -externalActivityWindowMs && age <= externalActivityWindowMs ? 'active' : 'unknown'
  }
  if (status === 'completed' || status === 'failed' || (status === 'interrupted' && (stored || last?.completedAt != null))) return 'idle'
  return 'unknown'
}

// Web streams share the Host's single native subscription. Attach it only
// after the base bridge has authorized and registered this particular stream.
class WriteControlPeer extends CodexTransferPeer {
  publishInbound(threadId, frame) {
    // Cache the sanitized frame on the pending approval itself. Its lifetime
    // follows the upstream response, expiry, detach and terminal-turn cleanup.
    const approval = this.domain.approvals.get(frame.params?.requestHandle)
    if (approval?.connectionId === this.context.connectionId && approval.threadId === threadId && approval.method === frame.method) {
      approval.frame = frame
    }
    return super.publishInbound(threadId, frame)
  }

  async openStream(input) {
    const result = await super.openStream(input)
    await this.domain.publishQuestion(result.threadId, this)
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
  #questions = new CodexQuestions()
  #threads = new Map()
  #runningTurns = new Map()
  #releases = new Map()
  #resumedBy = new Map()
  #idleClaims = new Map()
  #goalWriters = new Map()
  #rejectedStarts = new WeakMap()
  #usageCache = new Map()
  #turnPermissions = new Map()
  #serviceTiers = new Map()
  #serviceTierServer
  #pendingPermissions = new Map()
  #writeQueue = new Map()
  #pendingReads = new Map()
  #threadListModels = new WeakMap()
  #verifiedIdleTurns = new Map()
  #emptyThreads = new Set()
  #observedThreads = new Set()
  #joiningThreads = new Set()
  #externalQueues = new Set()
  #ownedQueues = new Map()
  #watchedQueueSteers = new Set()
  #queueReceiptDirectory
  #startupProbe = true
  #standby = false
  #wakeRetryConfig

  constructor(config, logger, createAppServer, restartDelays) {
    const endpoint = process.env.XW_CODE_CODEX_ENDPOINT
    const tokenFile = process.env.XW_CODE_CODEX_TOKEN_FILE
    const shared = Boolean(endpoint || tokenFile)
    const factory = shared
      ? (_binary, log) => new SharedCodexAppServerClient(endpoint, tokenFile, log)
      : (binary, log) => new StdioCodexAppServerClient(binary, log, command =>
        spawn(command, ['app-server', '-c', 'thread_unload_delay_secs=0'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }))
    super(config, logger, createAppServer ?? factory, restartDelays)
    this.sharedAppServer = shared
    this.#queueReceiptDirectory = config.dataDir
  }

  rememberPermission(threadId, value) {
    const mode = codexPermissionMode(value)
    if (mode) this.permissionPresets.set(threadId, mode)
    else this.permissionPresets.delete(threadId)
  }

  async reportedPermission(threadId, thread) {
    const live = this.permissionPresets.get(threadId)
    // An unloaded thread may have been changed by a separate Codex process.
    // For a loaded thread, its current settings can be newer than the index.
    const loadedHere = thread?.status?.type ? thread.status.type !== 'notLoaded' : this.#resumedBy.has(threadId)
    if (live && loadedHere) return live
    const indexed = await readCodexIndex(db => {
      const row = db.prepare('SELECT sandbox_policy, approval_mode, rollout_path FROM threads WHERE id = ?').get(threadId)
      if (!row?.sandbox_policy) return
      const sandbox = JSON.parse(row.sandbox_policy)
      return { path:row.rollout_path, managed:sandbox?.type === 'managed',
        mode:codexPermissionMode({sandbox, approvalPolicy:row.approval_mode}) }
    }, 'state_5.sqlite')
    const canRefine = !indexed?.mode || indexed.managed || indexed.mode === 'workspace-write'
    const path = canRefine && (thread?.path ?? indexed?.path)
    const turn = path && await readCodexIndex(db => db.prepare('SELECT turn_id AS id, rollout_byte_offset AS offset FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT 1').get(threadId))
    const recorded = turn && await turnPermission(threadId, path, process.env.CODEX_HOME || join(homedir(), '.codex'), turn, this.#turnPermissions)
    const latest = this.permissionPresets.get(threadId)
    if (latest && latest !== live) return latest
    if (recorded && (!indexed?.mode || indexed.managed || recorded === 'auto-review')) return recorded
    return indexed?.mode || latest || null
  }

  async startOnce() {
    const wakeConfig = this.#standby && this.available ? this.config : this.#wakeRetryConfig
    this.#wakeRetryConfig = undefined
    if (this.#standby) this.available = false
    await super.startOnce()
    this.#standby = false
    // Only the first, validated private process can be an unused startup
    // probe. Once a peer has connected, a disconnected writer may still own
    // a turn, approval or goal. Never stop a live or shared server on idle.
    if (this.#startupProbe && !this.sharedAppServer && super.isAvailable()) {
      this.#standby = true
      await this.disposeAppServer(this.appServer)
    }
    this.#startupProbe = false
    // The configured service and Host can start in either order.
    if (this.sharedAppServer && this.state === 'unavailable' && this.unavailableCode === 'CODEX_SHARED_CONNECT_FAILED') {
      this.scheduleRestart()
    }
    // A validated private server can exit during the second initialization,
    // before the upstream unavailable listener is armed. Retry only startup
    // with the usual bounded backoff. The failed RPC is never replayed.
    if (wakeConfig === this.config && !this.closed && this.config.enabled &&
        this.state === 'unavailable' && transientWakeFailures.has(this.unavailableCode)) {
      this.scheduleRestart()
      if (this.restartTimer !== undefined) this.#wakeRetryConfig = wakeConfig
    }
  }

  async restartAfterFailure() {
    if (!this.#wakeRetryConfig) return super.restartAfterFailure()
    // Rejoin startPromise so reconfiguration waits for an in-flight retry,
    // and each attempt stops on authentication or other permanent errors.
    if (!this.closed && this.config === this.#wakeRetryConfig && this.config.enabled) return this.start()
  }

  isAvailable() {
    // Keep the capability visible between the successful account check and
    // the first request. The new process checks the account again before use.
    return super.isAvailable() || (this.#standby && !this.closed && this.config.enabled &&
      (this.available || this.state === 'starting'))
  }

  async #wake(connectionId, dispatch) {
    const peer = this.peers.get(connectionId)
    if (!peer) throw new RpcError('CODEX_CONNECTION_CLOSED', 'The Codex connection is closed.')
    // A first request may arrive while the probe is still closing. start()
    // coalesces concurrent wake requests and participates in reconfiguration.
    if (this.startPromise) await this.startPromise
    if (this.#standby && (this.available || this.startPromise) && !this.closed) await this.start()
    if (this.closed || this.peers.get(connectionId) !== peer) {
      throw new RpcError('CODEX_CONNECTION_CLOSED', 'The Codex connection is closed.')
    }
    if (this.#standby || !super.isAvailable()) throw new RpcError('CODEX_UNAVAILABLE', 'Codex App Server is not available.')
    return dispatch()
  }

  resolveThreadWorkspace(connectionId, threadId) {
    const resolve = () => super.resolveThreadWorkspace(connectionId, threadId)
    return this.#standby ? this.#wake(connectionId, resolve) : resolve()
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
        if (this.closed || !this.config.enabled || binary === candidates.at(-1) || (error instanceof RpcError &&
          ['CODEX_AUTH_REQUIRED', 'CODEX_CLOSED'].includes(error.code))) throw error
      }
    }
  }

  async handleInbound(message) {
    const { threadId, turn, status } = message.params ?? {}
    if (threadId || message.kind === 'request') this.#startupProbe = false
    const goalEnded = threadId && message.kind === 'notification' && (message.method === 'thread/goal/cleared' ||
      (message.method === 'thread/goal/updated' && message.params.goal?.threadId === threadId && message.params.goal.status !== 'active'))
      && this.#goalWriters.delete(threadId)
    if (message.kind === 'notification' && ['account/rateLimits/updated', 'account/updated'].includes(message.method)) {
      this.onAccountQuotaChanged?.()
      return
    }
    if (message.kind === 'notification' && message.method === 'thread/settings/updated') {
      this.#rememberServiceTier(threadId, message.params.threadSettings?.serviceTier)
      this.#pendingPermissions.get(threadId)?.(codexPermissionMode(message.params))
    }
    const closed = message.kind === 'notification' && message.method === 'thread/closed'
    const unloaded = closed || (message.kind === 'notification' && message.method === 'thread/status/changed' && status?.type === 'notLoaded')
    let questionNotice
    if (threadId && message.kind === 'notification') {
      const changed = this.#questions.clear(this.appServer, q => q.threadId === threadId && (
        (message.method === 'serverRequest/resolved' && q.upstreamId === message.params.requestId) ||
        (message.method === 'turn/completed' && q.turnId === turn?.id) ||
        (message.method === 'turn/started' && turn?.id && q.turnId !== turn.id) ||
        (message.method === 'thread/status/changed' && ['idle', 'systemError'].includes(status?.type)) ||
        unloaded))
      if (changed) questionNotice = this.#notifyQuestions(threadId)
    }
    if (message.kind === 'notification' && message.method === 'turn/completed' && threadId &&
        turn?.status === 'completed' && typeof turn.id === 'string') {
      // A shared server may publish threads outside this Host's workspaces.
      this.reportTask?.('codex', threadId, 'completed', turn.id, async () => {
        const { thread } = await this.readKnownThread(threadId)
        return !thread.source?.subAgent && thread.source !== 'subAgent'
      })
    }
    if (this.#watchedQueueSteers.size && message.kind === 'notification' && message.method === 'item/started' &&
        message.params?.item?.type === 'userMessage' &&
        this.#watchedQueueSteers.has(submissionHash([threadId,message.params.turnId,message.params.item.clientId]))) {
      void this.#confirmSteerEvent(message.params).catch(() => {
        this.logger?.warn('Could not reconcile a queued Codex message from the live turn')
      })
    }
    if (message.kind === 'notification' && message.method === 'thread/queue/changed' && threadId) {
      await this.#publishQueueChanged(threadId)
      if (this.#ownedQueues.has(threadId)) await this.releaseNativeWriter(threadId)
      return
    }
    if (threadId && (['thread/closed','turn/started','turn/completed'].includes(message.method) ||
        (message.method === 'thread/status/changed' && status?.type !== 'active'))) this.#joiningThreads.delete(threadId)
    let lostTurn = false
    if (threadId && unloaded) {
      // App Server can unload without a final turn/completed. A later send must
      // reacquire the native writer instead of steering a no-longer-live turn.
      lostTurn = this.#runningTurns.delete(threadId)
      this.turnOwners.delete(threadId)
      this.permissionPresets.delete(threadId)
      this.#serviceTiers.delete(threadId)
      this.#externalQueues.delete(threadId)
      this.#goalWriters.delete(threadId)
      this.#forgetOwnedQueue(threadId)
      if (closed) this.#releases.get(threadId)?.closed(true)
      this.#clearIdleClaim(threadId)
      this.#emptyThreads.delete(threadId)
      this.#resumedBy.delete(threadId)
      this.#observedThreads.delete(threadId)
    }
    if (threadId && message.method === 'turn/started' && turn?.id) {
      const queued = this.#ownedQueues.get(threadId)
      if (queued && queued.fromTurn !== turn.id) queued.started?.()
      this.#externalQueues.delete(threadId)
      const writer = this.#goalWriters.get(threadId)
      if (writer && !this.sharedAppServer && !queued && !this.#runningTurns.has(threadId) && !this.turnOwners.has(threadId)) {
        this.#runningTurns.set(threadId, {id:turn.id, peerDeviceId:writer.peerDeviceId})
        if (this.peerDeviceIds.get(writer.connectionId) === writer.peerDeviceId) this.turnOwners.set(threadId, {...writer, turnId:turn.id})
      }
      this.#clearIdleClaim(threadId)
      this.#emptyThreads.delete(threadId)
      const active = this.#runningTurns.get(threadId)
      if (active && (!active.id || active.id === turn.id)) active.id = turn.id
      else this.#runningTurns.set(threadId, {id: turn.id, hostQueued:Boolean(queued)})
      this.#verifiedIdleTurns.delete(threadId)
    }
    const active = this.#runningTurns.get(threadId)
    const activeId = active?.id
    let restoredSender = false
    if (message.kind === 'notification' && active?.hostQueued && !active.queueInputSeen) {
      const starting = message.method === 'turn/started'
      const item = starting && Array.isArray(turn?.items)
        ? turn.items.find(entry => entry?.type === 'userMessage')
        : message.method === 'item/started' && message.params?.item
      if (item?.type === 'userMessage' && activeId === (starting ? turn.id : message.params.turnId)) {
        // A later steer must never turn the sender of a follow-up message
        // into the owner of an unrelated turn.
        active.queueInputSeen = true
        restoredSender = this.#restoreQueuedSender(threadId, active, item)
      }
    }
    const quotaTurn = message.method === 'error' && message.params?.willRetry === false &&
      isRpcUsageLimit(message.params.error) ? message.params.turnId : undefined
    if (threadId && quotaTurn && this.#questions.clear(this.appServer, q => q.threadId === threadId && q.turnId === quotaTurn)) {
      questionNotice = this.#notifyQuestions(threadId)
    }
    // The start reply may lag both the current completion and late frames
    // from another turn. Match by id once the App Server identifies this turn.
    const finished = message.method === 'turn/completed' ? turn?.id : quotaTurn
    if (active && !activeId && typeof finished === 'string') {
      active.pendingCompletions ??= new Set()
      active.pendingCompletions.add(finished)
    }
    const quotaEnded = activeId && quotaTurn === activeId
    const terminal = activeId && ((message.method === 'turn/completed' && turn?.id === activeId)
      || quotaEnded
      || (message.method === 'thread/status/changed' && (status?.type === 'idle' || status?.type === 'systemError')))
    const owner = this.turnOwners.get(threadId)
    // A terminal frame can arrive without serverRequest/resolved. Retire only
    // that turn's approvals: an older completion must not dismiss a new prompt.
    if (threadId && (closed || finished) && this.approvals.size) {
      for (const [handle, approval] of this.approvals) {
        if (approval.threadId === threadId && (closed || (approval.frame?.params?.turnId ?? activeId) === finished)) {
          this.approvals.delete(handle)
        }
      }
      this.scheduleApprovalExpiry()
    }
    // Tell subscribers to invalidate the Stop button and any pending approval
    // without marking an interrupted answer as successfully completed.
    const unloadedNotice = closed && lostTurn && super.handleInbound({kind:'notification', method:'thread/status/changed',
      params:{threadId, status:{type:'notLoaded'}}})
    const publish = super.handleInbound(message)
    // Upstream clears ownership for any completion, even a late completion
    // from the rejected turn arriving during the user's next attempt.
    if (owner && active && message.method === 'turn/completed' && turn?.id && turn.id !== activeId)
      this.turnOwners.set(threadId, owner)
    if (terminal) {
      this.#runningTurns.delete(threadId)
      if (quotaEnded && owner && (!owner.turnId || owner.turnId === activeId)) this.turnOwners.delete(threadId)
      await this.releaseNativeWriter(threadId)
    }
    if (goalEnded && !terminal) await this.releaseNativeWriter(threadId)
    if (unloadedNotice) await Promise.all([publish, unloadedNotice])
    else await publish
    await questionNotice
    if (threadId && (terminal || restoredSender || message.method === 'turn/started' || unloaded)) {
      await this.#publishControl(threadId)
    }
  }

  createPeer(context, publish) {
    this.#startupProbe = false
    const peer = new WriteControlPeer(this, context, publish, this.logger)
    this.peers.set(context.connectionId, peer)
    this.peerDeviceIds.set(context.connectionId, context.peerDeviceId)
    return peer
  }

  async #readSharedActiveTurn(threadId, server, assertCurrent) {
    assertCurrent()
    const page = await this.callUpstream('thread/turns/list', {threadId, limit:1, sortDirection:'desc', itemsView:'summary'})
    assertCurrent()
    const turn = page?.data?.[0]
    if (this.appServer === server && this.#joiningThreads.has(threadId) && turn?.status === 'inProgress' && turn.id && !this.#runningTurns.has(threadId)) {
      this.#runningTurns.set(threadId, {id:turn.id})
    }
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
        await this.#readSharedActiveTurn(threadId, server, assertCurrent)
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
          this.#externalQueues.delete(threadId)
        }
      } catch (error) {
        // A separately launched desktop may own this thread; its persisted
        // history is still readable. Host-created first drafts are already live.
        if (!['CODEX_THREAD_BUSY','CODEX_THREAD_UNMATERIALIZED'].includes(error.code)) throw error
        if (error.code === 'CODEX_THREAD_BUSY') await this.#probeExternalQueue(threadId)
      }
      assertCurrent()
      await this.#publishControl(threadId)
    })
  }

  stopObservingSharedThread(threadId) {
    return this.#withWriter(threadId, async () => {
      if (this.hasSubscriber(threadId) || !this.#observedThreads.delete(threadId)) return
      if (!this.#idleClaims.has(threadId)) await this.releaseNativeWriter(threadId)
    })
  }

  async handleServerRequest(message) {
    if (message.method === 'item/tool/requestUserInput') {
      const threadId = message.params?.threadId
      if (this.sharedAppServer && !this.hasSubscriber(threadId) && !this.#runningTurns.get(threadId)?.peerDeviceId) return
      if (await this.#questions.receive(this.requireAppServer(), message)) await this.#notifyQuestions(threadId)
      return
    }
    // Other native subscribers can receive the same approval. An observing
    // Host must leave decisions on their turns to the originating client.
    const {threadId, turnId} = message.params ?? {}
    const active = this.#runningTurns.get(threadId)
    if (this.sharedAppServer && !active?.peerDeviceId) return
    // Detach drops the native approval route, but the turn still belongs to
    // the same device. Restore only a single authorized stream for this turn.
    const approval = message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval'
    if (approval && active?.hostQueued && turnId !== active.id) {
      if (!this.sharedAppServer) await this.requireAppServer().respond(message.id, {decision:'decline'})
      return
    }
    if (approval && active?.peerDeviceId && turnId &&
        active.id === turnId && !this.turnOwners.has(threadId)) {
      const matches = [...this.peers].filter(([id, peer]) =>
        this.peerDeviceIds.get(id) === active.peerDeviceId && peer.hasThreadSubscription(threadId))
      if (matches.length === 1) {
        const [connectionId] = matches[0]
        this.turnOwners.set(threadId, {connectionId, peerDeviceId:active.peerDeviceId, turnId})
      }
    }
    await super.handleServerRequest(message)
    if (!this.reportTask || !approval) return
    for (const [handle, pending] of this.approvals) {
      if (pending.upstreamId === message.id && pending.threadId === threadId) {
        // Transferring input replaces the UI handle; the native approval remains pending.
        const server = this.appServer
        this.reportTask('codex', pending.threadId, 'approval', handle, () =>
          this.appServer === server && [...this.approvals.values()].some(item =>
            item.upstreamId === pending.upstreamId && item.threadId === pending.threadId && item.expiresAt > Date.now()))
        break
      }
    }
  }

  #canAnswer(threadId, turnId, connectionId) {
    const active = this.#runningTurns.get(threadId)
    const owner = this.turnOwners.get(threadId)
    const deviceId = this.peerDeviceIds.get(connectionId)
    return Boolean(deviceId && (!owner || owner.connectionId === connectionId) &&
      (active ? (!active.id || active.id === turnId) && active.peerDeviceId === deviceId
        : owner?.turnId === turnId && owner.peerDeviceId === deviceId))
  }

  async publishQuestion(threadId, peer, clear = false) {
    if (!peer.hasThreadSubscription(threadId)) return
    const [request] = this.#questions.list(this.appServer, threadId, turnId => this.#canAnswer(threadId, turnId, peer.context.connectionId))
    if (request || clear) await peer.publishInbound(threadId, { method: 'dsh/question/changed', params: { threadId, request: request ?? null } })
  }

  #notifyQuestions(threadId) {
    return Promise.allSettled([...this.peers.values()].map(peer => this.publishQuestion(threadId, peer, true)))
  }

  async releaseNativeWriter(threadId, explicit = false) {
    if (this.#runningTurns.has(threadId) || this.turnOwners.has(threadId) || this.#emptyThreads.has(threadId)) return false
    // Codex schedules another goal turn after reporting the previous turn
    // complete. Unsubscribing here stops the scheduler with the goal still active.
    if (!explicit && this.#goalWriters.has(threadId)) return false
    const queued = this.#ownedQueues.get(threadId)
    if (queued) {
      if (queued.checking) return false
      queued.checking = true
      try {
        // Codex removes an entry before emitting its turn/started. Unsubscribing
        // in that gap loses the second turn's events even though the model runs.
        let started
        const nextTurn = new Promise(resolve => { started = resolve })
        queued.started = started
        const pending = await readThreadQueue(this, threadId, {firstPage:true})
        if (pending?.length || this.#runningTurns.has(threadId)) return false
        let timer
        try {
          timer = setTimeout(started, 2000)
          await nextTurn
        } finally { clearTimeout(timer) }
        if (this.#runningTurns.has(threadId) || this.turnOwners.has(threadId) || this.#ownedQueues.get(threadId) !== queued) return false
        this.#forgetOwnedQueue(threadId)
      } catch {
        if (this.#ownedQueues.get(threadId) === queued && !queued.retry) {
          queued.retry = setTimeout(() => {
            queued.retry = undefined
            if (this.#ownedQueues.get(threadId) === queued) void this.releaseNativeWriter(threadId)
          }, 5000)
          queued.retry.unref?.()
        }
        return false
      }
      finally { queued.checking = false; queued.started = undefined }
    }
    if (this.sharedAppServer && this.#observedThreads.has(threadId) && this.hasSubscriber(threadId)) {
      this.#clearIdleClaim(threadId)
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
    try {
      const released = await release.done
      if (released) {
        this.#clearIdleClaim(threadId)
        this.#resumedBy.delete(threadId)
      }
      return released
    } finally {
      clearTimeout(timer)
      if (this.#releases.get(threadId) === release) this.#releases.delete(threadId)
    }
  }

  #forgetServiceTiers() {
    this.#serviceTierServer = undefined
    this.#serviceTiers.clear()
  }

  async close() {
    // The upstream shutdown closes the process directly, bypassing disposeAppServer.
    try { await super.close() }
    finally { this.#forgetServiceTiers() }
  }

  async disposeAppServer(server) {
    if (server === this.appServer) {
      this.#forgetServiceTiers()
      this.#questions.clear(server, () => true)
      for (const id of this.#idleClaims.keys()) this.#clearIdleClaim(id)
      this.#runningTurns.clear()
      this.#goalWriters.clear()
      for (const release of this.#releases.values()) release.closed()
      this.#releases.clear()
      this.#resumedBy.clear()
      this.#verifiedIdleTurns.clear()
      this.#emptyThreads.clear()
      this.#observedThreads.clear()
      this.#externalQueues.clear()
      for (const threadId of this.#ownedQueues.keys()) this.#forgetOwnedQueue(threadId)
    }
    return super.disposeAppServer(server)
  }

  #clearIdleClaim(threadId) {
    const claim = this.#idleClaims.get(threadId)
    if (claim) {
      clearTimeout(claim.timer)
      this.#idleClaims.delete(threadId)
    }
  }

  #reserveIdleWriter(threadId, connectionId, peerDeviceId) {
    this.#clearIdleClaim(threadId)
    const claim = {connectionId, peerDeviceId}
    this.#idleClaims.set(threadId, claim)
    this.#resumedBy.set(threadId, {connectionId, peerDeviceId})
    this.#scheduleIdleRelease(threadId, claim)
  }

  #scheduleIdleRelease(threadId, claim) {
    claim.timer = setTimeout(() => this.#expireIdleClaim(threadId, claim), idleClaimMs).unref()
  }

  #expireIdleClaim(threadId, claim) {
    return this.#withWriter(threadId, async () => {
      if (this.#idleClaims.get(threadId) !== claim) return
      clearTimeout(claim.timer)
      // A failed or slow unsubscribe can still leave our native writer loaded.
      // Keep its owner and allow a later retry until closure is confirmed.
      if (!await this.releaseNativeWriter(threadId) && this.#idleClaims.get(threadId) === claim) {
        this.#scheduleIdleRelease(threadId, claim)
      }
      await this.#publishControl(threadId)
    })
  }

  async detachPeer(connectionId) {
    const detach = super.detachPeer(connectionId)
    const releases = []
    for (const [threadId, claim] of this.#idleClaims) {
      if (claim.connectionId !== connectionId) continue
      if (this.closed) this.#clearIdleClaim(threadId)
      else releases.push(this.#expireIdleClaim(threadId, claim))
    }
    if (this.sharedAppServer && !this.closed) {
      for (const threadId of this.#observedThreads) {
        if (!this.hasSubscriber(threadId)) releases.push(this.stopObservingSharedThread(threadId))
      }
    }
    await Promise.all([detach, ...releases])
  }

  #rememberServiceTier(threadId, tier) {
    if (!threadId || (typeof tier !== 'string' && tier !== null)) return
    if (this.#serviceTierServer !== this.appServer) {
      this.#serviceTiers.clear()
      this.#serviceTierServer = this.appServer
    }
    this.#serviceTiers.delete(threadId)
    this.#serviceTiers.set(threadId, tier)
    if (this.#serviceTiers.size > 256) this.#serviceTiers.delete(this.#serviceTiers.keys().next().value)
  }

  #threadTier(thread) {
    const tier = this.#serviceTiers.get(thread.id)
    if (thread.serviceTier !== undefined || thread.status?.type === 'notLoaded' || tier === undefined || this.#serviceTierServer !== this.appServer) return {}
    return {serviceTier: tier}
  }

  // When no projects are registered, the fallback roots belong to this page.
  // Reusing another list's roots can hide an entire archive or later page.
  readWorkspaceAuthority(listedThreads) {
    return listedThreads === undefined
      ? super.readWorkspaceAuthority()
      : super.readWorkspaceAuthorityUncached(listedThreads)
  }

  // Share only identical in-flight native reads. Keep each peer's access checks,
  // projection and connection lifetime independent, and retain no settled data.
  async #shareRead(key, read) {
    const server = this.requireAppServer()
    const active = this.#pendingReads.get(key)
    if (active?.server === server) return active.promise
    const promise = read()
    this.#pendingReads.set(key, {server, promise})
    try { return await promise }
    finally {
      if (this.#pendingReads.get(key)?.promise === promise) this.#pendingReads.delete(key)
    }
  }

  async callUpstream(method, params) {
    if (method === 'thread/list' || method === 'project/list' || method === 'model/list') {
      const result = await this.#shareRead(JSON.stringify([method, params]), () => super.callUpstream(method, params))
      // The upstream list sanitizer predates model metadata. Keep the selection
      // for this request only, and attach it after the workspace access check.
      const models = this.#threadListModels.get(params)
      if (models && Array.isArray(result?.data)) {
        for (const row of result.data) {
          if (typeof row?.id !== 'string' || typeof row.model !== 'string' || !row.model.trim() || row.model.length > 128) continue
          const selection = { model: row.model }
          if (typeof row.reasoningEffort === 'string' && row.reasoningEffort.length <= 32) selection.reasoningEffort = row.reasoningEffort
          if (row.serviceTier === null || (typeof row.serviceTier === 'string' && row.serviceTier.length <= 128)) selection.serviceTier = row.serviceTier
          models.set(row.id, selection)
        }
      }
      return result
    }
    const id = params?.threadId
    // Explicitly switching back to the manual presets must also reset the reviewer.
    if (['thread/settings/update','thread/resume'].includes(method) && params?.approvalPolicy &&
        (params.sandboxPolicy || params.sandbox) && !params.approvalsReviewer) params = {...params, approvalsReviewer:'user'}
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
      if (['thread/start','thread/resume','thread/fork'].includes(method)) this.#rememberServiceTier(result?.thread?.id, result?.serviceTier)
      if (method === 'thread/resume' && result?.thread?.id === id && result.approvalsReviewer) this.rememberPermission(id, result)
      if (active && result?.turn?.id && this.#runningTurns.get(id) === active) {
        this.#clearIdleClaim(id)
        active.id = result.turn.id
        this.#emptyThreads.delete(id)
        // This has to run before the peer scope check: a phone disconnecting
        // while turn/start is in flight must not leave a completed turn locked.
        const finished = active.pendingCompletions?.has(active.id)
        delete active.pendingCompletions
        if (finished || hasTerminalTurn(result.turn) || isRpcUsageLimit(result.turn.error)) {
          this.#runningTurns.delete(id)
          const current = this.turnOwners.get(id)
          if (current === owner || current?.turnId === active.id) this.turnOwners.delete(id)
          await this.releaseNativeWriter(id)
          await this.#publishControl(id)
        }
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
    if (turn) {
      if (device && turn.id && turn.peerDeviceId === device) return {canRelease:true, canSteer:true, turnId:turn.id}
      if (device && turn.id && (turn.peerDeviceId || turn.hostQueued || this.sharedAppServer)) return {canRelease:false, canTakeOver:true, turnId:turn.id}
      return {canRelease:false}
    }
    const claim = this.#idleClaims.get(threadId)
    if (device && claim && device !== claim.peerDeviceId) return {canRelease:false, canTakeOver:true}
    const canRelease = Boolean(device && this.#resumedBy.get(threadId)?.peerDeviceId === device &&
      thread?.status?.type === 'idle' && !this.turnOwners.has(threadId) && !this.#emptyThreads.has(threadId))
    return { canRelease, ...(!canRelease && device && this.#externalQueues.has(threadId) && {canQueue:true}) }
  }

  async #probeExternalQueue(threadId) {
    try {
      const result = await this.callUpstream('thread/queue/list', {threadId})
      if (Array.isArray(result?.data) && this.#queueReceiptDirectory) {
        this.#externalQueues.add(threadId)
        if (this.#externalQueues.size > 512) this.#externalQueues.delete(this.#externalQueues.values().next().value)
        return true
      }
    } catch {
      // Older App Servers do not implement this experimental queue.
    }
    this.#externalQueues.delete(threadId)
    return false
  }

  // This path may run after a restart or a change of writer. Only the inner
  // submission record proves we originally dispatched through the queue.
  async #recoverQueuedInput(key, {threadId, clientUserMessageId, input}, assertCurrent) {
    const directory = this.#queueReceiptDirectory
    const prior = await withQueueReceipts(directory, db =>
      db.prepare('SELECT accepted, digest FROM submissions WHERE id=?').get(key))
    assertCurrent()
    if (!prior) return
    const digest = submissionHash(nativeQueueInput(parseCodexCall('turn/start', {threadId, input}).params.input))
    if (prior.digest !== digest) throw new RpcError('REQUEST_CONFLICT', '此消息标识已用于不同的内容。')
    if (!prior.accepted) {
      // Empty can mean already consumed. Duplicate client IDs are legal in
      // native queues, so only a unique, complete match can confirm delivery.
      const matches = await readThreadQueue(this, threadId, {
        assertCurrent,
        preview: entry => entry.clientUserMessageId === clientUserMessageId &&
          queueInputDigest(entry) === digest && entry.id,
      }).catch(() => null)
      assertCurrent()
      const confirmed = matches?.filter(Boolean)
      if (confirmed?.length !== 1) return
      const sender = this.#ownedQueues.get(threadId)?.senders.get(clientUserMessageId)
      if (sender?.digest === digest && submissionHash([sender.peerDeviceId, threadId, clientUserMessageId]) === key) {
        sender.itemId ??= confirmed[0]
      }
      await withQueueReceipts(directory, db => db.prepare('UPDATE submissions SET accepted=1 WHERE id=? AND digest=?').run(key, digest))
      await this.#publishQueueChanged(threadId)
    }
    return {status:'queued', clientUserMessageId}
  }

  async #queueExternalTurn(connectionId, params, assertCurrent, expectedTurnId) {
    const {threadId, clientUserMessageId} = params
    // Apply exactly the normal Remote turn restrictions (including image types,
    // sizes and canonical base64). Native localImage paths are never admitted.
    const validated = parseCodexCall('turn/start', {threadId, input:params.input}).params.input
    const input = nativeQueueInput(validated)
    await this.readKnownThread(threadId)
    assertCurrent()
    const device = this.peerDeviceIds.get(connectionId)
    const directory = this.#queueReceiptDirectory
    if (!directory || !device) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '此主机无法使用原窗口的发送队列。')
    const key = submissionHash([device, threadId, clientUserMessageId])
    const digest = submissionHash(input)
    const dispatch = await withQueueReceipts(directory, db => {
      if (db.prepare('SELECT 1 FROM submissions WHERE id=?').get(key)) return false
      assertCurrent()
      const permitted = expectedTurnId
        ? this.#runningTurns.get(threadId)?.id === expectedTurnId
        : this.#externalQueues.has(threadId) && !this.#runningTurns.has(threadId) && !this.#idleClaims.has(threadId)
      if (!permitted) {
        throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '请重新检查原窗口的输入状态。')
      }
      // Retain receipts through browser reloads and Host restarts. No message
      // content or account credentials are stored in this file.
      db.prepare('DELETE FROM submissions WHERE created < ?').run(Date.now() - 90 * 86400_000)
      if (db.prepare('SELECT count(*) AS n FROM submissions').get().n >= 100000) {
        throw new RpcError('RATE_LIMITED', '原窗口发送记录已满。')
      }
      const claim = db.prepare('INSERT OR IGNORE INTO submissions VALUES(?,?,0,?)').run(key, digest, Date.now())
      return claim.changes > 0
    })
    const uncertain = () => new RpcError('CODEX_QUEUE_UNCONFIRMED', '这条消息可能已交给原窗口。请在会话记录中核对。')
    if (!dispatch) {
      const recovered = await this.#recoverQueuedInput(key, params, assertCurrent)
      if (!recovered) throw uncertain()
      return recovered
    }
    assertCurrent()
    // A native queue may start the next turn before acknowledging queue/add.
    // Keep only the sender and content digest, never the prompt or images.
    let sender
    if (expectedTurnId) {
      if (!this.#ownedQueues.has(threadId)) this.#ownedQueues.set(threadId, {fromTurn:expectedTurnId, senders:new Map()})
      const {senders} = this.#ownedQueues.get(threadId)
      sender = senders.has(clientUserMessageId) ? null : {connectionId, peerDeviceId:device, digest}
      senders.set(clientUserMessageId, sender)
    }
    const response = await this.callUpstream('thread/queue/add', {threadId, clientUserMessageId, input}).catch(() => null)
    if (response?.queuedSubmission?.clientUserMessageId !== clientUserMessageId) throw uncertain()
    if (sender) sender.itemId = response.queuedSubmission.id
    await withQueueReceipts(directory, db => db.prepare('UPDATE submissions SET accepted=1 WHERE id=?').run(key))
    await this.#publishQueueChanged(threadId)
    return {status:'queued', clientUserMessageId}
  }

  async #publishQueueChanged(threadId) {
    await Promise.allSettled([...this.peers.values()].filter(peer => peer.hasThreadSubscription(threadId))
      .map(peer => peer.publishInbound(threadId, {method:'dsh/threadQueue/changed', params:{threadId}})))
  }

  #restoreQueuedSender(threadId, active, item) {
    const queued = this.#ownedQueues.get(threadId)
    const sender = queued?.senders.get(item.clientId)
    if (!sender?.digest || active.id === queued.fromTurn || !Array.isArray(item.content) ||
        queueInputDigest({clientUserMessageId:item.clientId, input:item.content}) !== sender.digest) return false
    queued.senders.delete(item.clientId)
    // Respect a prior explicit takeover. If the original connection dropped,
    // handleServerRequest will look for a unique subscription on that device.
    if (active.peerDeviceId || this.turnOwners.has(threadId)) return false
    const {connectionId, peerDeviceId} = sender
    active.peerDeviceId = peerDeviceId
    if (this.peerDeviceIds.get(connectionId) === peerDeviceId && this.peers.get(connectionId)?.hasThreadSubscription(threadId)) {
      this.turnOwners.set(threadId, {connectionId, peerDeviceId, turnId:active.id})
    }
    return true
  }

  #forgetQueueItem(threadId, entry) {
    const senders = this.#ownedQueues.get(threadId)?.senders
    const sender = senders?.get(entry.clientUserMessageId)
    if (sender && (!sender.itemId || sender.itemId === entry.id)) senders.delete(entry.clientUserMessageId)
  }

  #forgetOwnedQueue(threadId) {
    const queued = this.#ownedQueues.get(threadId)
    if (!queued) return
    clearTimeout(queued.retry)
    queued.started?.()
    this.#ownedQueues.delete(threadId)
  }

  async #removeSteeredItem(threadId, itemId, digest, assertCurrent) {
    // A confirmed steer can be followed by a lost delete acknowledgement.
    // Retry only cleanup and never delete content subsequently edited in Codex.
    for (let attempt = 0; ; attempt++) {
      try {
        const entry = (await readThreadQueue(this, threadId, {assertCurrent, itemId}))?.[0]
        if (!entry) return
        if (digest !== queueItemDigest(entry)) {
          throw new RpcError('CODEX_QUEUE_CHANGED', '已引导原消息，队列中编辑后的内容已保留。')
        }
        assertCurrent()
        const result = await this.callUpstream('thread/queue/delete', {threadId, queuedSubmissionId:itemId})
        if (typeof result?.deleted !== 'boolean') throw new RpcError('CODEX_INVALID_RESPONSE', '尚未确认队列更新。')
        if (result.deleted) this.#forgetQueueItem(threadId, entry)
        return
      } catch (error) {
        assertCurrent()
        if (attempt || !['CODEX_UPSTREAM_ERROR','CODEX_REQUEST_TIMEOUT','CODEX_INVALID_RESPONSE'].includes(error.code)) throw error
      }
    }
  }

  async #confirmSteerEvent({threadId, turnId, item}) {
    const match = await confirmQueueSteer(this.#queueReceiptDirectory, threadId, turnId, item)
    if (!match) return
    // Cleanup never dispatches input. Recheck workspace and connection scope
    // before removing the matching native draft, just like the original RPC.
    const connection = [...this.peers].find(([id, peer]) => this.peerDeviceIds.get(id) && peer.hasThreadSubscription(threadId))
    if (!connection) return
    const assertCurrent = this.captureCallScope(connection[0])
    await this.readKnownThread(threadId)
    assertCurrent()
    await this.#removeSteeredItem(threadId, match.item_id, match.digest, assertCurrent)
    this.#watchedQueueSteers.delete(await forgetQueueSteer(this.#queueReceiptDirectory, match.receipt))
    await this.#publishQueueChanged(threadId)
  }

  #watchQueueSteer(event) {
    this.#watchedQueueSteers.add(event)
    if (this.#watchedQueueSteers.size > 4096) this.#watchedQueueSteers.delete(this.#watchedQueueSteers.values().next().value)
  }

  // A terminal can start a turn while the Host reconnects. Rediscover it
  // only on an existing live subscription, without acquiring a native writer.
  async #recoverObservedTurn(threadId, assertCurrent) {
    if (!this.#observedThreads.has(threadId) || this.#runningTurns.has(threadId)) return
    await this.#withWriter(threadId, async () => {
      assertCurrent()
      if (!this.#observedThreads.has(threadId) || this.#runningTurns.has(threadId)) return
      const server = this.appServer
      this.#joiningThreads.add(threadId)
      try {
        const {thread} = await this.readKnownThread(threadId)
        if (thread.status?.type === 'active' && this.#joiningThreads.has(threadId)) {
          await this.#readSharedActiveTurn(threadId, server, assertCurrent)
        }
      } catch (error) {
        // Older servers can still list or delete a queued message.
        if (!['METHOD_NOT_FOUND','METHOD_NOT_ALLOWED'].includes(error.code)) throw error
      } finally { this.#joiningThreads.delete(threadId) }
    })
  }

  // A stream first opened while an independent Codex held the writer may
  // still be open when the thread moves to our shared App Server. Reading
  // controls must not resume an idle thread or infer ownership from disk.
  async #unobservedSharedTurn(threadId, thread, assertCurrent) {
    if (!this.sharedAppServer || thread.status?.type !== 'active' || !this.hasSubscriber(threadId) ||
        this.#observedThreads.has(threadId) || this.#runningTurns.has(threadId)) return
    const server = this.appServer
    try {
      const cursors = new Set()
      let cursor
      while (true) {
        const loaded = await this.callUpstream('thread/loaded/list', {limit:256, ...(cursor && {cursor})})
        assertCurrent()
        if (server !== this.appServer || !Array.isArray(loaded?.data)) return
        if (loaded.data.includes(threadId)) break
        cursor = loaded.nextCursor
        if (typeof cursor !== 'string' || !cursor.trim() || cursor.length > 4096 ||
            cursors.has(cursor) || cursors.size >= 255) return
        cursors.add(cursor)
      }
      const turns = await this.callUpstream('thread/turns/list', {threadId, limit:1, sortDirection:'desc', itemsView:'summary'})
      assertCurrent()
      const turn = turns?.data?.[0]
      if (server === this.appServer && turn?.status === 'inProgress' && typeof turn.id === 'string') return turn.id
    } catch (error) {
      if (!['METHOD_NOT_FOUND','METHOD_NOT_ALLOWED'].includes(error.code)) throw error
    }
  }

  async #joinSharedTurn(threadId, thread, expectedTurnId, assertCurrent) {
    if (!expectedTurnId || this.#runningTurns.has(threadId) ||
        await this.#unobservedSharedTurn(threadId, thread, assertCurrent) !== expectedTurnId) return
    const resumed = await this.#resumeWithLiveTurn(threadId, {threadId, excludeTurns:true}, assertCurrent)
    if (resumed.thread.status?.type === 'idle') {
      await this.releaseNativeWriter(threadId)
    } else if (resumed.thread.status?.type === 'active' && this.hasSubscriber(threadId)) {
      this.#observedThreads.add(threadId)
      this.#externalQueues.delete(threadId)
    }
    assertCurrent()
  }

  async #manageQueue(connectionId, input, assertCurrent) {
    const parsed = queueRequest.safeParse(input)
    if (!parsed.success) throw new RpcError('INVALID_MESSAGE', '无效的队列操作。')
    const {method, params:{threadId,itemId,expectedTurnId}} = parsed.data
    if (method === 'dsh/threadQueue/readEdit' || method === 'dsh/threadQueue/update') {
      return this.#withWriter(threadId, async () => {
        assertCurrent()
        await this.readKnownThread(threadId)
        const result = await editThreadQueue(this, parsed.data, assertCurrent, saved => {
          const sender = this.#ownedQueues.get(threadId)?.senders.get(saved.clientUserMessageId)
          if (sender?.itemId === saved.id) sender.digest = queueInputDigest(saved)
        })
        if (result.updated) await this.#publishQueueChanged(threadId)
        return result
      })
    }
    const {thread} = await this.readKnownThread(threadId)
    assertCurrent()
    if (method === 'dsh/threadQueue/list') {
      const state = observedState(thread)
      const checkInput = this.#queueReceiptDirectory && (state === 'active' || this.#runningTurns.has(threadId))
      const previews = await readThreadQueue(this, threadId, {
        assertCurrent, preview:entry => queuePreview(entry, checkInput),
      })
      if (!previews?.length) return {supported:previews !== null, items:[]}
      const steerable = previews.some(item => item.canSteer)
      if (steerable && this.sharedAppServer && state === 'active') await this.#recoverObservedTurn(threadId, assertCurrent)
      assertCurrent()
      const control = this.#control(connectionId, threadId, thread)
      const recovered = steerable && !control.turnId && state === 'active' && await this.#unobservedSharedTurn(threadId, thread, assertCurrent)
      const turnId = control.canSteer || control.canTakeOver ? control.turnId : recovered
      let unavailableReason
      if (!this.#queueReceiptDirectory) unavailableReason = 'unavailable'
      else if (state === 'waitingApproval' || state === 'waitingInput' || this.#questions.has(this.appServer, threadId) ||
          [...this.approvals.values()].some(approval => approval.threadId === threadId)) unavailableReason = 'waiting'
      else if (!turnId) unavailableReason = control.canQueue ? 'external' : state === 'idle' ? 'idle' : 'unavailable'
      const items = previews.map(item => item.canSteer && turnId && !unavailableReason
        ? {...item, turnId}
        : {...item, canSteer:false, steerUnavailableReason:unavailableReason ?? 'unsupportedInput'})
      return {supported:true, items}
    }
    return this.#withWriter(threadId, async () => {
      assertCurrent()
      if (method === 'dsh/threadQueue/steer') {
        if (!this.#queueReceiptDirectory) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '此主机无法引导排队消息。')
        // One receipt per native submission, shared by every authenticated device.
        // A retry after a confirmed steer only repeats the idempotent delete.
        const key = submissionHash(['queue-steer', threadId, itemId])
        const receipt = await submitWithReceipt(this.#queueReceiptDirectory, key, key, async markDispatched => {
          const entries = await readThreadQueue(this, threadId, {assertCurrent, itemId})
          assertCurrent()
          const entry = entries?.find(entry => entry.id === itemId)
          if (!entry) return {steered:false}
          const input = steerableInput(entry)
          if (input) await this.#joinSharedTurn(threadId, thread, expectedTurnId, assertCurrent)
          const initial = this.#control(connectionId, threadId, thread)
          if (initial.turnId !== expectedTurnId) throw new RpcError('CODEX_CONTROL_CHANGED', '当前轮次已变化，请重新查看队列。')
          if (!input || !initial.turnId || !(initial.canSteer || initial.canTakeOver)) {
            throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '当前轮次无法引导这条排队消息。')
          }
          const control = await this.#changeWriter(connectionId, {
            threadId, action:initial.canSteer ? 'acquire' : 'takeover', expectedTurnId:initial.turnId,
          }, assertCurrent, true)
          assertCurrent()
          if (!control.canSteer || control.turnId !== initial.turnId) throw new RpcError('CODEX_THREAD_BUSY', '当前轮次已变化。')
          const latest = (await readThreadQueue(this, threadId, {assertCurrent, itemId}))?.[0]
          if (!latest) return {steered:false}
          if (queueItemDigest(latest) !== queueItemDigest(entry)) {
            throw new RpcError('CODEX_QUEUE_CHANGED', '这条消息已编辑，请重新查看队列。')
          }
          const {event, digest} = await rememberQueueSteer(this.#queueReceiptDirectory, key, threadId, control.turnId, entry, input)
          this.#watchQueueSteer(event)
          assertCurrent()
          markDispatched()
          const result = await this.#callInternal(connectionId, {method:'turn/steer', params:{
            threadId, input, expectedTurnId:control.turnId, clientUserMessageId:entry.clientUserMessageId,
            // Preserve metadata already accepted by this native queue. It is
            // never exposed to the remote device or taken from its request.
            ...(entry.responsesapiClientMetadata != null && {responsesapiClientMetadata:entry.responsesapiClientMetadata}),
          }}, assertCurrent)
          if (result?.turnId !== control.turnId) throw new RpcError('CODEX_INVALID_RESPONSE', '尚未确认引导结果。')
          return {steered:true, digest}
        }).catch(async error => {
          if (error.code !== 'CODEX_SUBMIT_UNCONFIRMED') throw error
          const confirmed = await findSteerConfirmation(this, this.#queueReceiptDirectory, key, threadId, assertCurrent, event => this.#watchQueueSteer(event))
          if (confirmed) return confirmed
          throw error
        })
        if (!receipt.steered) return receipt
        await this.#removeSteeredItem(threadId, itemId, receipt.digest, assertCurrent)
        this.#watchedQueueSteers.delete(await forgetQueueSteer(this.#queueReceiptDirectory, key))
        await this.#publishQueueChanged(threadId)
        return {steered:true}
      }
      const entries = await readThreadQueue(this, threadId, {assertCurrent, itemId})
      if (entries === null) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '当前 Codex 版本不支持消息队列。')
      if (!entries.length) return {deleted:false}
      assertCurrent()
      const result = await this.callUpstream('thread/queue/delete', {threadId, queuedSubmissionId:itemId})
      if (typeof result?.deleted !== 'boolean') throw new RpcError('CODEX_INVALID_RESPONSE', '尚未确认队列更新。')
      if (result.deleted) this.#forgetQueueItem(threadId, entries[0])
      await this.#publishQueueChanged(threadId)
      if (this.#ownedQueues.has(threadId)) await this.releaseNativeWriter(threadId)
      return {deleted:result.deleted}
    })
  }

  async #publishControl(threadId) {
    const notifications = []
    for (const [connectionId, peer] of this.peers) {
      if (!peer.hasThreadSubscription(threadId)) continue
      notifications.push(this.publishQuestion(threadId, peer))
      const writeControl = this.#control(connectionId, threadId, {status:{type:'idle'}})
      notifications.push(peer.publishInbound(threadId, {
        method:'dsh/writeControl/changed', params:{threadId, writeControl},
      }))
    }
    await Promise.allSettled(notifications)
  }

  #moveApprovals(threadId, turnId, connectionId) {
    const target = this.peers.get(connectionId)
    const pending = [...this.approvals].filter(([, approval]) => approval.threadId === threadId && approval.connectionId !== connectionId)
    if (pending.some(([, approval]) => !approval.frame || (approval.frame.params?.turnId && approval.frame.params.turnId !== turnId)) ||
        (pending.length && !target?.hasThreadSubscription(threadId))) {
      throw new RpcError('CODEX_CONTROL_CHANGED', '请在已打开的会话中重新接管输入。')
    }
    const notices = []
    for (const [previousHandle, approval] of pending) {
      const previousPeer = this.peers.get(approval.connectionId)
      this.approvals.delete(previousHandle)
      const requestHandle = randomUUID()
      const frame = {...approval.frame, params:{...approval.frame.params, requestHandle}}
      this.approvals.set(requestHandle, {...approval, connectionId, frame})
      if (previousPeer) notices.push(previousPeer.publishInbound(threadId, {
        method:'serverRequest/resolved', params:{threadId, requestId:approval.upstreamId},
      }))
      notices.push(target.publishInbound(threadId, frame))
    }
    return Promise.allSettled(notices)
  }

  // Use the authority-checked native metadata and an actual native resume.
  // A historical inProgress row alone cannot prove a live writer still exists.
  async #changeWriter(connectionId, { threadId, action, expectedTurnId }, assertCurrent, forInput = false) {
    await this.#releases.get(threadId)?.done
    assertCurrent()
    const {thread, cwd} = await this.readKnownThread(threadId)
    assertCurrent()
    if (action === 'takeover') await this.#joinSharedTurn(threadId, thread, expectedTurnId, assertCurrent)
    if (forInput && (['waitingApproval','waitingInput'].includes(observedState(thread)) || this.#questions.has(this.appServer, threadId) ||
        [...this.approvals.values()].some(approval => approval.threadId === threadId))) {
      throw new RpcError('CODEX_INPUT_WAITING', '请先处理当前轮次的审批或输入请求，再发送消息。')
    }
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
    const device = this.peerDeviceIds.get(connectionId)
    const idleClaim = this.#idleClaims.get(threadId)
    if (action === 'takeover') {
      const current = this.#runningTurns.get(threadId)
      // A gesture on an idle reservation cannot take over a newly started turn.
      if (expectedTurnId !== current?.id) throw new RpcError('CODEX_CONTROL_CHANGED', '会话状态已变化，请重新选择接管输入。')
      if (current?.id && (current.peerDeviceId || current.hostQueued || this.sharedAppServer)) {
        const moved = this.#moveApprovals(threadId, current.id, connectionId)
        current.peerDeviceId = device
        if (this.#goalWriters.has(threadId)) this.#goalWriters.set(threadId, {connectionId, peerDeviceId:device})
        this.turnOwners.set(threadId, {connectionId, peerDeviceId:device, turnId:current.id})
        await moved
        return {status:'busy', ...this.#control(connectionId, threadId, thread)}
      }
      if (idleClaim && thread.status?.type === 'idle') {
        this.#reserveIdleWriter(threadId, connectionId, device)
        if (this.#goalWriters.has(threadId)) this.#goalWriters.set(threadId, {connectionId, peerDeviceId:device})
        return {status:'ready', canRelease:true}
      }
    }
    if (idleClaim && idleClaim.peerDeviceId !== device) return {status: 'busy', ...control}
    if (this.#runningTurns.has(threadId) || this.turnOwners.has(threadId) || (!forInput && thread.status?.type === 'active')) {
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
      if (!await this.releaseNativeWriter(threadId, true)) throw new RpcError('CODEX_THREAD_BUSY', 'Codex has not confirmed release of the idle thread.')
      this.#goalWriters.delete(threadId)
      return { status: 'released', canRelease: false }
    }
    if (idleClaim && thread.status?.type === 'idle') {
      this.#reserveIdleWriter(threadId, connectionId, device)
      return {status: 'ready', canRelease: true}
    }
    if (this.#emptyThreads.has(threadId) && thread.status?.type === 'idle') return { status: 'ready', canRelease: false }
    let resumed
    const server = this.appServer
    try {
      resumed = await this.#resumeWithLiveTurn(threadId, { threadId, ...(cwd && {cwd}), excludeTurns: true }, assertCurrent)
    } catch (error) {
      if (error.code === 'CODEX_THREAD_BUSY') {
        const canQueue = await this.#probeExternalQueue(threadId)
        assertCurrent()
        return { status:'external', canRelease:false, ...(canQueue && {canQueue:true}) }
      }
      // A Host-created first draft already lives in our App Server and would
      // be lost if unsubscribed before its first message creates the rollout.
      if (thread.status?.type === 'idle' && (error.code === 'CODEX_THREAD_UNMATERIALIZED' ||
          (error.code === 'CODEX_UPSTREAM_ERROR' && error.message.includes('not persisted yet')))) {
        return {status: 'ready', canRelease: false}
      }
      throw error
    }
    try { assertCurrent() } catch (error) {
      // A connection can disappear while native resume is pending. Only the
      // original App Server can own the idle subscription just acquired.
      if (this.appServer === server && resumed?.thread?.id === threadId && resumed.thread.status?.type === 'idle') {
        await this.releaseNativeWriter(threadId)
      }
      throw error
    }
    if (resumed?.thread?.id !== threadId) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex returned a different thread.')
    this.#externalQueues.delete(threadId)
    if (this.sharedAppServer && this.hasSubscriber(threadId)) this.#observedThreads.add(threadId)
    if (resumed.thread.status?.type === 'active' || this.#runningTurns.has(threadId) || this.turnOwners.has(threadId)) {
      return {status: 'busy', ...this.#control(connectionId, threadId)}
    }
    // Closing the native subscription here would let the previous app reclaim
    // it between this acknowledgement and the phone's subsequent turn/start.
    this.#reserveIdleWriter(threadId, connectionId, device)
    if (resumed.thread.status?.type === 'idle' && ['inProgress', 'running'].includes(indexed?.status)) {
      this.#verifiedIdleTurns.set(threadId, indexed.id)
      if (this.#verifiedIdleTurns.size > 128) this.#verifiedIdleTurns.delete(this.#verifiedIdleTurns.keys().next().value)
    }
    return { status: 'ready', canRelease: true }
  }

  async #submitInput(connectionId, params, assertCurrent) {
    const {clientUserMessageId, followUpBehavior, ...input} = params ?? {}
    if (followUpBehavior !== undefined && !['steer','queue','alternate'].includes(followUpBehavior)) {
      throw new RpcError('INVALID_MESSAGE', '无效的后续消息处理方式。')
    }
    if (!z.string().uuid().safeParse(clientUserMessageId).success) {
      throw new RpcError('INVALID_MESSAGE', '发送消息需要有效的请求标识。')
    }
    const start = parseTurnStart(input)
    const {threadId} = start.params
    const directory = this.#queueReceiptDirectory
    if (!directory) throw new RpcError('METHOD_NOT_ALLOWED', '此 Host 尚未配置自动发送。')
    return this.#withWriter(threadId, async () => {
      await this.readKnownThread(threadId)
      assertCurrent()
      const key = submissionHash([this.peerDeviceIds.get(connectionId), threadId, clientUserMessageId])
      return submitWithReceipt(directory, key, submissionHash(followUpBehavior ? {...start.params,followUpBehavior} : start.params), async markDispatched => {
        let control = await this.#changeWriter(connectionId, {threadId, action:'acquire'}, assertCurrent, true)
        let behavior = followUpBehavior
        if ((control.turnId || control.status === 'external') &&
            (behavior === 'alternate' || (behavior === undefined && control.turnId))) {
          const settings = await this.callUpstream('config/read', {includeLayers:false}).catch(error => {
            if (['METHOD_NOT_FOUND','METHOD_NOT_ALLOWED'].includes(error.code)) return null
            throw error
          })
          assertCurrent()
          const queueByDefault = settings?.config?.desktop?.followUpQueueMode === 'queue'
          behavior = (behavior === 'alternate' ? !queueByDefault : queueByDefault) ? 'queue' : 'steer'
        }
        if (control.turnId && (control.canSteer || control.canTakeOver)) {
          if (behavior === 'queue') {
            if (await readThreadQueue(this, threadId, {assertCurrent, firstPage:true}) === null) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '当前 Codex 版本不支持消息排队。')
            assertCurrent()
            markDispatched()
            return this.#queueExternalTurn(connectionId, params, assertCurrent, control.turnId)
          }
        }
        if (control.canTakeOver) {
          control = await this.#changeWriter(connectionId, {
            threadId, action:'takeover', expectedTurnId:control.turnId,
          }, assertCurrent, true)
        }
        assertCurrent()
        if (control.status === 'external') {
          if (behavior === 'steer' && followUpBehavior !== undefined) {
            throw new RpcError('CODEX_QUEUE_STEER_UNAVAILABLE', '这条会话由独立的 Codex 窗口持有，只能向它排队发送。')
          }
          if (!control.canQueue) throw new RpcError('CODEX_QUEUE_UNAVAILABLE', '原窗口持有输入权，当前 Codex 版本不支持排队。请关闭原会话后重试。')
          markDispatched()
          return this.#queueExternalTurn(connectionId, params, assertCurrent)
        }
        if (control.canSteer && control.turnId) {
          const steer = {method:'turn/steer', params:{threadId, expectedTurnId:control.turnId, input:start.params.input}}
          markDispatched()
          await this.#callInternal(connectionId, steer, assertCurrent)
          await this.#publishControl(threadId)
          return {status:'steered', clientUserMessageId, turnId:control.turnId}
        }
        if (control.status !== 'ready') throw new RpcError('CODEX_THREAD_BUSY', '当前轮次正在切换，请稍后再次发送。')
        markDispatched()
        const result = await this.#callInternal(connectionId, start, assertCurrent)
        if (isRpcUsageLimit(result?.turn?.error)) throw new RpcError('CODEX_USAGE_LIMIT_EXCEEDED', 'Codex subscription usage limit reached.')
        if (typeof result?.turn?.id !== 'string') throw new RpcError('CODEX_INVALID_RESPONSE', '没有收到 Codex 轮次标识。')
        return {status:'started', clientUserMessageId, turnId:result.turn.id}
      }, () => this.#recoverQueuedInput(key, params, assertCurrent))
    })
  }

  async #threadControl(connectionId, input, assertCurrent) {
    const parsed = threadControlRequest.safeParse(input)
    if (!parsed.success) throw new RpcError('INVALID_MESSAGE', '无效的会话目标或权限请求。')
    const {method, params} = parsed.data
    const {threadId} = params
    if (method === 'thread/goal/get') {
      await this.readKnownThread(threadId)
      assertCurrent()
      return this.callUpstream(method, {threadId})
    }
    return this.#withWriter(threadId, async () => {
      const control = await this.#changeWriter(connectionId, {threadId, action:'acquire'}, assertCurrent, true)
      assertCurrent()
      if (method === 'thread/goal/set' && control.status === 'external') {
        throw new RpcError('CODEX_THREAD_BUSY', '请在占用会话的 Codex 窗口发送目标，或关闭该会话后在这里重试。草稿已保留。')
      }
      // A goal is a thread setting. A subscribed native turn on the same
      // daemon can accept it while keeping its original approval/input owner.
      const running = this.#runningTurns.get(threadId)
      const sharedNativeGoal = method === 'thread/goal/set' && this.sharedAppServer && control.canTakeOver &&
        control.turnId && running?.id === control.turnId && !running.peerDeviceId && !running.hostQueued && !this.turnOwners.has(threadId)
      if (control.status !== 'ready' && !control.canSteer && !sharedNativeGoal) {
        throw new RpcError('CODEX_THREAD_BUSY', '当前会话由其他客户端控制，请先在原窗口完成本轮或接管输入。')
      }
      if (method === 'thread/goal/set') {
        // Codex starts the goal turn itself. A shared daemon also serves other native
        // clients, so its next turn/started alone cannot establish remote ownership.
        const writer = {connectionId, peerDeviceId:this.peerDeviceIds.get(connectionId)}
        const previous = this.#goalWriters.get(threadId)
        let claim
        if (control.status === 'ready' && !this.sharedAppServer) {
          this.#reserveIdleWriter(threadId, connectionId, writer.peerDeviceId)
          claim = this.#idleClaims.get(threadId)
        }
        try {
          // Native goal/set schedules its own turn and has no model fields.
          // Configure that thread before asking the scheduler to start it.
          const {threadId, objective, ...settings} = params
          if (Object.keys(settings).length) {
            await this.callUpstream('thread/settings/update', {threadId, ...settings})
            assertCurrent()
          }
          this.#goalWriters.set(threadId, writer)
          const result = await this.callUpstream(method, {threadId, objective, origin:'user', status:'active'})
          if (result?.goal?.threadId !== threadId || result.goal.objective !== objective || result.goal.status !== 'active') {
            throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex 未确认已启用这个目标。')
          }
          return result
        } catch (error) {
          if (this.#goalWriters.get(threadId) === writer) {
            if (previous) this.#goalWriters.set(threadId, previous)
            else this.#goalWriters.delete(threadId)
          }
          if (claim && this.#emptyThreads.has(threadId) && this.#idleClaims.get(threadId) === claim) this.#clearIdleClaim(threadId)
          throw error
        }
      }
      let confirm
      let timer
      const confirmation = new Promise(resolve => { confirm = resolve })
      this.#pendingPermissions.set(threadId, confirm)
      try {
        await this.callUpstream('thread/settings/update', {
          threadId, approvalPolicy:'on-request', approvalsReviewer:'auto_review', permissions:':workspace',
        })
        // Older servers may ignore an unknown field and still acknowledge the RPC.
        timer = setTimeout(() => confirm(undefined), 2000)
        if (await confirmation !== 'auto-review') {
          throw new RpcError('CODEX_PERMISSION_UNCONFIRMED', 'Codex 未确认「帮我批准」，请检查主机版本和会话权限。')
        }
        return {permissionPreset:'auto-review'}
      } finally {
        clearTimeout(timer)
        this.#pendingPermissions.delete(threadId)
      }
    })
  }

  async call(connectionId, input) {
    if (this.#standby) return this.#wake(connectionId, () => this.call(connectionId, input))
    if (input?.method === 'turn/start' && input.params && Object.hasOwn(input.params, 'serviceTier')) {
      if (!tieredStartEnvelope.safeParse(input).success) throw new RpcError('INVALID_MESSAGE', '无效的 Codex 轮次请求。')
      const assertCurrent = this.captureCallScope(connectionId)
      assertCurrent()
      const result = await this.callInternal(connectionId, parseTurnStart(input.params), assertCurrent)
      assertCurrent()
      return result
    }
    if (input?.method === 'dsh/threadHistoryTail') return this.#historyTail(connectionId, input)
    if (input?.method === 'dsh/threadDisplayHistory') {
      if (!this.peers.has(connectionId) || !this.peerDeviceIds.get(connectionId)) {
        throw new RpcError('CODEX_THREAD_NOT_ALLOWED', 'This connection is no longer available.')
      }
      const request = displayHistoryRequest.safeParse(input)
      if (!request.success) throw new RpcError('INVALID_MESSAGE', 'Invalid Codex display history request.')
      const {threadId} = request.data.params
      // Keep the native read's authorization, desktop questions, permissions
      // and attachment lookup. Project before serializing large tool results.
      const result = await super.call(connectionId, {method:'thread/read', params:{threadId, includeTurns:true}})
      if (result?.thread?.id !== threadId) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex returned an unexpected thread.')
      // The old client projected after JSON dropped undefined fields. Preserve
      // the distinction between an omitted permission and an explicit reset.
      const raw = {...result}
      if (raw.permissionPreset === undefined) delete raw.permissionPreset
      const view = projectCodexHistoryView(raw)
      if ('permissionPreset' in view && view.permissionPreset === undefined) view.permissionPreset = null
      const itemsRevision = displayItemsRevision(view)
      if (itemsRevision) {
        view.itemsRevision = itemsRevision
        if (request.data.params.ifItemsRevision === itemsRevision) {
          return {...view, items:[], itemsUnchanged:true}
        }
      }
      this.peers.get(connectionId).captureHistoryPreview(raw.thread)
      return view
    }
    if (input?.method === 'dsh/question/answer') {
      const threadId = input.params?.threadId
      if (!this.peers.get(connectionId)?.hasThreadSubscription(threadId)) {
        throw new RpcError('CODEX_THREAD_NOT_ALLOWED', '请打开提问所在的会话。')
      }
      await this.#questions.answer(this.requireAppServer(), input.params, turnId => this.#canAnswer(threadId, turnId, connectionId))
      await this.#notifyQuestions(threadId)
      return { answered: true }
    }
    const queue = input?.method === 'dsh/queueExternalTurn'
    const submit = input?.method === 'dsh/submitInput'
    const control = ['thread/goal/set','thread/goal/get'].includes(input?.method) ||
      (input?.method === 'thread/resume' && input.params?.permissionPreset === 'auto-review')
    const quota = input?.method === 'account/rateLimits/read'
    const manageQueue = typeof input?.method === 'string' && input.method.startsWith('dsh/threadQueue/')
    if (!queue && !submit && !quota && !manageQueue && !control && input?.method !== 'dsh/threadWriteControl') return super.call(connectionId, input)
    if (!this.peers.has(connectionId) || !this.peerDeviceIds.get(connectionId)) {
      throw new RpcError('CODEX_THREAD_NOT_ALLOWED', 'This connection is no longer available.')
    }
    const assertCurrent = this.captureCallScope(connectionId)
    if (control) {
      const result = await this.#threadControl(connectionId, input, assertCurrent)
      assertCurrent()
      if (input.method.startsWith('thread/goal/') && !(input.method === 'thread/goal/get' && result?.goal === null) &&
          (result?.goal?.threadId !== input.params.threadId || typeof result.goal.objective !== 'string' || typeof result.goal.status !== 'string')) {
        throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex 未返回当前会话的目标。')
      }
      return result
    }
    if (manageQueue) {
      const result = await this.#manageQueue(connectionId, input, assertCurrent)
      assertCurrent()
      return result
    }
    if (quota) {
      if (!rateLimitsRequest.safeParse(input).success) throw new RpcError('INVALID_MESSAGE', 'Invalid Codex account limit request.')
      return readCodexRateLimits(this, assertCurrent)
    }
    if (submit) {
      const result = await this.#submitInput(connectionId, input.params, assertCurrent)
      assertCurrent()
      return result
    }
    const parsed = (queue ? externalQueue : writeControl).safeParse(input)
    if (!parsed.success) throw new RpcError('INVALID_MESSAGE', 'The Codex write-control request is invalid.')
    const params = parsed.data.params
    const result = await this.#withWriter(params.threadId, async () => {
      if (queue) return this.#queueExternalTurn(connectionId, params, assertCurrent)
      const result = await this.#changeWriter(connectionId, params, assertCurrent)
      if (['ready', 'released'].includes(result.status) || (params.action === 'takeover' && result.canRelease)) {
        await this.#publishControl(params.threadId)
      }
      return result
    })
    assertCurrent()
    return result
  }

  #checkedRecord(threadId, record) {
    if (record && this.#verifiedIdleTurns.get(threadId) === record.id && ['running','inProgress'].includes(record.status)) {
      return {...record, status: 'interrupted'}
    }
    return record
  }

  async #historyTail(connectionId, input) {
    if (!this.peers.has(connectionId) || !this.peerDeviceIds.get(connectionId)) {
      throw new RpcError('CODEX_THREAD_NOT_ALLOWED', 'This connection is no longer available.')
    }
    const req = historyTailRequest.safeParse(input)
    if (!req.success) throw new RpcError('INVALID_MESSAGE', 'Invalid Codex history preview request.')
    const {threadId, maxTurns, indexedOnly} = req.data.params
    const assertCurrent = this.captureCallScope(connectionId)
    await this.readKnownThread(threadId)
    assertCurrent()
    const readIndex = () => readCodexIndex(db => indexedHistoryTail(db, threadId, maxTurns))
    let tail
    if (indexedOnly) {
      // Native pages limit item count, but a single tool result can be huge.
      // Passive warmups may only fetch message bodies within the SQL budget.
      tail = await this.#shareRead(JSON.stringify(['indexed-only-preview', threadId, maxTurns]), readIndex)
    } else if (maxTurns === 2) {
      // A slow download may already contain exactly the requested preview.
      // Keep the same authorization checks on both sides of this lookup.
      tail = this.peers.get(connectionId).transferringHistoryTail(threadId)
    }
    if (!indexedOnly && !tail) {
      try {
        tail = await this.#shareRead(JSON.stringify(['preview', threadId, maxTurns]),
          () => nativeHistoryTail(this, threadId, maxTurns))
      } catch (error) {
        if (!['CODEX_UPSTREAM_ERROR', 'CODEX_INVALID_RESPONSE', 'METHOD_NOT_FOUND', 'METHOD_NOT_ALLOWED',
          'CODEX_USAGE_LIMIT_EXCEEDED', 'CODEX_THREAD_BUSY', 'CODEX_REQUEST_TIMEOUT'].includes(error.code)) throw error
      }
    }
    assertCurrent()
    // Each peer rechecks workspace membership after the shared read, including
    // a passive index hit or miss, before returning any transcript data.
    const {thread} = await this.readKnownThread(threadId)
    assertCurrent()
    let latest
    if (indexedOnly || !tail) {
      if (!indexedOnly) tail = await this.#shareRead(JSON.stringify(['indexed-preview', threadId, maxTurns]), readIndex)
      // This preview already contains the latest turn from the same transaction.
      latest = tail?.turns.at(-1)
    } else if (thread.status?.type === 'notLoaded' && !hasTerminalTurn(tail.turns.at(-1))) {
      latest = await this.#shareRead(JSON.stringify(['indexed-latest', threadId]),
        () => readCodexIndex(db => latestTurnStatement(db, true)?.get(threadId)))
    }
    assertCurrent()
    if (!tail) throw new RpcError('CODEX_TAIL_UNAVAILABLE', 'No bounded Codex history preview is available.')
    // Reconciliation below mutates turn status and timing, not the shared preview.
    const bounded = { ...thread, preview: typeof thread.preview === 'string' ? thread.preview.slice(0, 160) : undefined,
      turns: tail.turns.map(turn => ({...turn})) }
    const recorded = thread.status?.type === 'notLoaded' ? this.#checkedRecord(threadId, latest) : undefined
    reconcileStoredTurn(bounded, recorded)
    const preview = { ...projectCodexHistoryView({thread: bounded, observedState: observedState(bounded, recorded)}),
      hasMoreTurns: tail.hasMoreTurns }
    const items = preview.items
    preview.items = []
    let bytesLeft = 48 * 1024 - Buffer.byteLength(JSON.stringify(preview))
    if (bytesLeft < 0) throw new RpcError('CODEX_TAIL_UNAVAILABLE', 'The thread metadata exceeds the inline preview limit.')
    for (let index = items.length - 1; index >= 0; index--) {
      // The bounded preview can start mid-turn, after an omitted user prompt.
      delete items[index].initialPrompt
      bytesLeft -= Buffer.byteLength(JSON.stringify(items[index])) + 1
      if (bytesLeft < 0) break
      preview.items.push(items[index])
    }
    preview.items.reverse()
    return preview
  }

  #rememberClipboardPaths(threadId, thread) {
    const paths = clipboardPaths(thread)
    this.#threads.delete(threadId)
    this.#threads.set(threadId, paths)
    if (this.#threads.size > 8) this.#threads.delete(this.#threads.keys().next().value)
    return paths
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
    if (call.method === 'thread/unarchive') {
      const {threadId} = call.params
      return this.#withWriter(threadId, async () => {
        assertCurrent()
        try {
          await this.readKnownThread(threadId)
        } catch (error) {
          if (error.code !== 'CODEX_THREAD_NOT_ALLOWED') throw error
          // Without registered projects, archiving the last thread of a cwd
          // removes that directory from the active catalog. Use the very same
          // authorized archive catalog the peer can see, including after restart.
          const authority = await this.readWorkspaceAuthority()
          if (authority.projectIds.size) throw error
          const cursors = new Set()
          let cursor
          for (;;) {
            assertCurrent()
            const page = await super.callInternal(connectionId, {method:'thread/list',
              params:{archived:true, limit:100, ...(cursor && {cursor})}}, assertCurrent)
            if (page.data.some(row => row.id === threadId)) break
            cursor = page.nextCursor
            if (!cursor || cursors.has(cursor)) throw error
            cursors.add(cursor)
          }
        }
        assertCurrent()
        const result = await this.callUpstream(call.method, call.params)
        if (result?.thread?.id !== threadId) throw new RpcError('CODEX_INVALID_RESPONSE', 'Codex returned a different thread.')
        await this.assertResultThreadAllowed(result)
        return result
      })
    }
    if (call.method === 'thread/archive') {
      const {threadId} = call.params
      // Native archive also accepts active turns. Serialize this check with Remote turn/start.
      return this.#withWriter(threadId, async () => {
        assertCurrent()
        const {thread} = await this.readKnownThread(threadId)
        const recorded = this.#checkedRecord(threadId, await readCodexIndex(db => latestTurnStatement(db).get(threadId)))
        assertCurrent()
        const state = observedState(thread, recorded)
        const ownerTurn = this.#runningTurns.get(threadId)?.id ?? this.turnOwners.get(threadId)?.turnId
        const finishedOwner = recorded?.id === ownerTurn && recorded?.completedAt != null &&
          ['completed', 'failed', 'interrupted'].includes(recorded.status)
        if (['active', 'waitingApproval', 'waitingInput'].includes(state) || (state === 'unknown' && isOpenTurn(recorded?.status)) || (ownerTurn && !finishedOwner) ||
            [...this.approvals.values()].some(approval => approval.threadId === threadId)) {
          throw new RpcError('CODEX_ARCHIVE_ACTIVE_TURN', '这条会话正在运行，请在本轮结束后归档。')
        }
        return this.callUpstream(call.method, call.params)
      })
    }
    if (['turn/start', 'turn/interrupt', 'turn/steer', 'thread/resume', 'thread/unsubscribe'].includes(call.method)) {
      return this.#withWriter(call.params.threadId, async () => {
        assertCurrent()
        const claim = this.#idleClaims.get(call.params.threadId)
        if (this.sharedAppServer && call.method === 'thread/unsubscribe') {
          const {threadId} = call.params
          await this.readKnownThread(threadId)
          assertCurrent()
          this.peers.get(connectionId)?.removeThreadSubscriptions(threadId)
          if (!this.hasSubscriber(threadId) && this.#observedThreads.delete(threadId) && !claim) {
            await this.releaseNativeWriter(threadId)
          }
          return {status:'unsubscribed'}
        }
        if (claim && claim.peerDeviceId !== this.peerDeviceIds.get(connectionId)) {
          await this.readKnownThread(call.params.threadId)
          assertCurrent()
          if (call.method === 'thread/unsubscribe') {
            this.peers.get(connectionId)?.removeThreadSubscriptions(call.params.threadId)
            return {status: 'unsubscribed'}
          }
          throw new RpcError('CODEX_THREAD_BUSY', 'Another Remote device has taken input for this thread.')
        }
        const active = this.#runningTurns.get(call.params.threadId)
        if (active && call.method.startsWith('turn/') && active.peerDeviceId !== this.peerDeviceIds.get(connectionId)) {
          throw new RpcError('CODEX_TURN_OWNED', 'Another Remote device owns this turn.')
        }
        try {
          return await this.#callInternal(connectionId, call, assertCurrent)
        } catch (error) {
          if ((call.method === 'thread/resume' || call.method === 'turn/start') && error.code === 'CODEX_THREAD_BUSY' &&
              !this.#idleClaims.has(call.params.threadId) && !this.#runningTurns.has(call.params.threadId)) {
            await this.readKnownThread(call.params.threadId)
            assertCurrent()
            if (await this.#probeExternalQueue(call.params.threadId)) await this.#publishControl(call.params.threadId)
          }
          throw error
        }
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
      const models = new Map()
      this.#threadListModels.set(call.params, models)
      const result = await super.callInternal(connectionId, call, assertCurrent)
      for (const thread of result.data) Object.assign(thread, models.get(thread.id))
      const rows = result.data.map(thread => [thread.id, thread.status?.type === 'notLoaded'])
      const index = rows.length && await this.#shareRead(JSON.stringify(['indexed-catalog', rows]),
        () => readCodexIndex(db => indexedCatalog(db, rows)))
      assertCurrent()
      if (index) for (const [i, thread] of result.data.entries()) {
        const revision = index.revisions?.[i]
        if (Number.isSafeInteger(revision)) thread.historyRevision = String(revision)
        if (thread.status?.type !== 'notLoaded') continue
        if (!index.turns) {
          thread.observedState = 'unknown'
          continue
        }
        const recorded = this.#checkedRecord(thread.id, index.turns[i])
        if (isOpenTurn(recorded?.status)) {
          thread.observedState = observedState(thread, recorded)
          if (thread.observedState === 'active') thread.status = { type: 'active', activeFlags: [] }
        }
      }
      return result
    }
    if (call.method === 'thread/read' && !call.params.includeTurns) {
      // Opening a subscription only needs metadata. readKnownThread checks
      // the current workspace authority and can obtain this from thread/list
      // on versions that refuse a direct read of a stored thread.
      const { thread } = await this.readKnownThread(threadId)
      const desktop = await readCodexIndex(db => ({
        revision: desktopHistoryRevision(db, threadId),
        lastTurn: thread.status?.type === 'notLoaded' ? latestTurnStatement(db).get(threadId) : undefined,
      }))
      const recorded = this.#checkedRecord(threadId, desktop?.lastTurn)
      // The list fallback has no path. Resolve it by the already authorized ID.
      const rollout = thread.path ?? await readCodexIndex(db =>
        db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(threadId)?.rollout_path, 'state_5.sqlite')
      const snapshot = await readCodexRolloutSnapshot(threadId, rollout, process.env.CODEX_HOME || join(homedir(), '.codex'), this.#usageCache)
      const permissionPreset = await this.reportedPermission(threadId, thread)
      assertCurrent()
      let control = this.#control(connectionId, threadId, thread)
      if (this.sharedAppServer && thread.status?.type === 'active' && !control.turnId && this.hasSubscriber(threadId)) {
        // A live subscription may have missed turn/started during reconnect.
        // Inspect live server state without acquiring a writer just to display Stop.
        try {
          await this.#recoverObservedTurn(threadId, assertCurrent)
          const loadedTurn = await this.#unobservedSharedTurn(threadId, thread, assertCurrent)
          control = this.#control(connectionId, threadId, thread)
          if (!control.turnId && loadedTurn) control = {...control, canTakeOver:true, turnId:loadedTurn}
        } catch { /* A transient probe failure must not block reading history. */ }
        assertCurrent()
      }
      return { displayHistoryVersion, thread: { ...thread, ...this.#threadTier(thread), turns: [] }, observedState: observedState(thread, recorded), observedTurnId: recorded?.id,
        permissionPreset, writeControl: control, ...(snapshot && { historyRevision: snapshot.revision }),
        ...(desktop?.revision !== undefined && { desktopHistoryRevision: desktop.revision }),
        ...(snapshot?.usage && { tokenUsage: snapshot.usage }) }
    }
    if (call.method === 'dsh/sessionHistory') {
      const thread = await this.readThreadForHistory(connectionId, threadId)
      if (thread.id === threadId && thread.turns?.length) {
        await readCodexIndex(db => restoreDesktopQuestions(db, thread))
      }
      const recorded = thread.status?.type === 'notLoaded' ? this.#checkedRecord(threadId, await readCodexIndex(db => latestTurnStatement(db).get(threadId))) : undefined
      const permissionPreset = await this.reportedPermission(threadId, thread)
      assertCurrent()
      reconcileStoredTurn(thread, recorded)
      const state = observedState(thread, recorded)
      const page = paginateCodexNativeHistory(projectCodexNativeHistory(thread, `codex:${threadId}`), call.params)
      const questions = pageQuestionItems(thread, page)
      if (questions) page.questionItems = questions
      // The native projection scans *all* turns for an unfinished row. Only the
      // current turn can still be running, and the thread may already be idle.
      delete page.activeTurnId
      if (['active', 'waitingApproval', 'waitingInput'].includes(state)) {
        const last = thread.turns?.at(-1)
        const activeId = this.#runningTurns.get(threadId)?.id ?? this.turnOwners.get(threadId)?.turnId ??
          (isOpenTurn(last?.status) ? last.id : undefined)
        if (activeId) page.activeTurnId = activeId
      }
      return { ...page, observedState:state, permissionPreset }
    }
    if (call.method !== 'dsh/sessionAttachment' || !attachmentId.startsWith('clipboard:')) {
      let result
      if (call.method === 'turn/start') {
        try {
          result = await super.callInternal(connectionId, call, assertCurrent)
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
        this.#externalQueues.delete(threadId)
        this.#resumedBy.set(threadId, {connectionId, peerDeviceId:this.peerDeviceIds.get(connectionId)})
        if (this.sharedAppServer && this.hasSubscriber(threadId)) this.#observedThreads.add(threadId)
      }
      if (call.method === 'thread/fork' && result.thread?.id && result.thread.turns?.length) {
        await this.releaseNativeWriter(result.thread.id)
        assertCurrent()
      }
      if (call.method === 'thread/read' && call.params.includeTurns && result.thread?.id === threadId) {
        result.thread = {...result.thread, ...this.#threadTier(result.thread)}
        if (result.thread.turns?.length) await readCodexIndex(db => restoreDesktopQuestions(db, result.thread))
        const last = result.thread.turns?.at(-1)
        const recorded = result.thread.status?.type === 'notLoaded' ? this.#checkedRecord(threadId, await readCodexIndex(db => latestTurnStatement(db).get(threadId))) : undefined
        assertCurrent()
        reconcileStoredTurn(result.thread, recorded)
        result.observedState = observedState(result.thread, recorded)
        if (last && recorded?.id === last.id) {
          result.externalTurnStatus = hasTerminalTurn(last) ? last.status : recorded.status
        }
        result.permissionPreset = codexPermissionMode(result) ?? await this.reportedPermission(threadId, result.thread)
        assertCurrent()
        this.#rememberClipboardPaths(threadId, result.thread)
      }
      if (call.method === 'thread/resume' && call.params.permissionPreset) {
        // A compatibility response for an unpersisted draft can echo the request
        // without applying it. Successful updates publish the effective settings.
        result.permissionPreset = this.permissionPresets.get(threadId) ?? await this.reportedPermission(threadId, result.thread)
        assertCurrent()
      }
      return result
    }
    assertCurrent()
    const name = attachmentId.slice('clipboard:'.length)
    const unavailable = () => new RpcError('CODEX_ATTACHMENT_NOT_FOUND', '此会话的剪贴板原图不可用。')
    const mediaType = codexClipboardMediaType(name)
    if (!mediaType) throw unavailable()
    // Resolve only a typed attachment from the workspace-authorized thread.
    await this.readKnownThread(threadId)
    assertCurrent()
    let source = this.#threads.get(threadId)?.get(name)
    if (!source) {
      // Live turns can add clipboard images after the last full thread/read.
      const thread = await this.readThreadForHistory(connectionId, threadId)
      assertCurrent()
      if (thread.id !== threadId) throw unavailable()
      source = this.#rememberClipboardPaths(threadId, thread).get(name)
    }
    if (!source) throw unavailable()
    const file = await realpath(source).catch(() => null)
    if (!file || basename(file) !== name || dirname(file) !== await realpath(tmpdir())) throw unavailable()
    const handle = await open(file, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_CODEX_CLIPBOARD_BYTES) throw unavailable()
      const data = await handle.readFile()
      assertCurrent()
      if (data.length > MAX_CODEX_CLIPBOARD_BYTES || codexImageMediaType(data) !== mediaType) throw unavailable()
      return { mediaType, data: data.toString('base64') }
    } finally { await handle.close() }
  }
}
