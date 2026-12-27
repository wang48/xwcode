import { AcpRemoteGateway as UpstreamGateway } from '../vendor/ds-harness-remote/dist/acp/gateway.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { randomUUID } from 'node:crypto'
import { ClaudeWriters } from './claude-writers.mjs'

// Only the authenticated holder can volunteer its own idle Claude conversation.
// Subsequent writers still use the normal ACP claim and workspace checks.
export class AcpRemoteGateway extends UpstreamGateway {
  pendingRelease = new Map()
  activeCalls = new Map()
  promptIds = new WeakMap()
  #retiring = new Map()
  #promptStarts = new WeakMap()
  #replaySweep

  constructor(config, logger, createAcp, ...rest) {
    super(config, logger, createAcp, ...rest)
    if (createAcp) return
    const upstream = this.createAcp
    this.createAcp = (binary, targetLogger, backend) => backend.id === 'claude'
      ? new ClaudeWriters(binary, targetLogger, undefined, { args: backend.args, cwd: backend.cwd, desktopMode: backend.desktopMode })
      : upstream(binary, targetLogger, backend)
  }

  bufferFrame(id, frame) {
    if (this.closed) return
    super.bufferFrame(id, frame)
    if (this.#replaySweep) return
    // A completed session may never be opened again. Apply the same upstream
    // replay TTL to those sessions even when nobody sends another message.
    this.#replaySweep = setInterval(() => {
      for (const key of this.recentFrames.keys()) this.pruneFrameBuffer(key)
      if (!this.recentFrames.size) this.#stopReplaySweep()
    }, 30_000)
    this.#replaySweep.unref?.()
  }

  #stopReplaySweep() {
    clearInterval(this.#replaySweep)
    this.#replaySweep = undefined
  }

  async close() {
    this.#stopReplaySweep()
    await Promise.all([super.close(), ...this.#retiring.values()])
  }

  async handleInbound(backend, message) {
    await super.handleInbound(backend, message)
    if (!this.reportTask || backend !== 'claude' || message.kind !== 'request' || message.method !== 'session/request_permission') return
    for (const [handle, pending] of this.approvals) {
      if (pending.backend === backend && pending.upstreamId === message.id && pending.sessionId === message.params?.sessionId) {
        this.reportTask(backend, pending.sessionId, 'approval', handle, () => this.approvals.has(handle))
        break
      }
    }
  }

  async publishToSession(id, frame) {
    const update = frame.params?.update
    const task = this.promptsInProgress.get(id)
    if (this.reportTask && task?.backend === 'claude' && frame.method === 'session/update' &&
        update?.sessionUpdate === 'prompt_completed' && update.stopReason === 'end_turn') {
      if (!this.promptIds.has(task)) this.promptIds.set(task, randomUUID())
      this.reportTask('claude', id, 'completed', this.promptIds.get(task))
    }
    return super.publishToSession(id, frame)
  }

  get desktopMode() {
    return this.backendInstances.get('claude')?.client.desktopMode ??
      this.config.backends.find(backend => backend.id === 'claude')?.desktopMode
  }

  get desktopOnly() { return this.desktopMode === 'text' || this.desktopMode === 'read' }

  status() {
    const status = super.status()
    if (this.desktopMode && status.availableBackends.includes('claude')) status.claudeDesktopMode = this.desktopMode
    return status
  }

  // Listing a verified Desktop project does not grant remote filesystem,
  // terminal, upload, model selection or session creation authority.
  resolveUploadWorkspace(connectionId, publicId) {
    if (this.desktopOnly && publicId.startsWith('claude:')) throw new RpcError('METHOD_NOT_ALLOWED', 'Claude Desktop uploads are disabled.')
    return super.resolveUploadWorkspace(connectionId, publicId)
  }

  async openToolStream(connectionId, sessionId, backend, ...args) {
    if (this.desktopOnly && backend === 'claude') throw new RpcError('METHOD_NOT_ALLOWED', 'Claude Desktop tools are disabled.')
    return super.openToolStream(connectionId, sessionId, backend, ...args)
  }

  async callInternal(connectionId, call, assertCurrent) {
    const backend = call.params.backend ?? this.sessionBackends.get(call.params.sessionId) ?? this.defaultBackend()
    if (backend !== 'claude') return super.callInternal(connectionId, call, assertCurrent)
    if (this.desktopOnly && !['initialize', 'dsh/workspaceList', 'dsh/sessionList', 'dsh/sessionHistory'].includes(call.method) &&
        !(this.desktopMode === 'text' && ['session/load', 'session/prompt', 'session/cancel'].includes(call.method))) {
      throw new RpcError('METHOD_NOT_ALLOWED', 'This Claude Desktop operation is not enabled.')
    }
    const result = await super.callInternal(connectionId, call, assertCurrent)
    if (call.method === 'session/prompt' && result.accepted) {
      const started = this.#promptStarts.get(call.params)
      if (started && !await started) return { accepted: false, stopReason: 'cancelled' }
    }
    if (call.method === 'dsh/sessionList') {
      const desktop = this.requireAcp('claude').desktop
      if (desktop) for (const row of result.items) {
        if (desktop.matches(row.conversationId, row.cwd)) row.claudeDesktop = true
      }
    }
    return result
  }

  assertStreamable(connectionId, sessionId) {
    const desktop = this.desktopMode === 'text' && this.requireAcp('claude').desktop
    if (this.desktopMode === 'read' || (this.desktopMode === 'text' &&
        !desktop?.matches(sessionId, this.sessionCwds.get(sessionId)?.cwd))) {
      const code = desktop && desktop.has(sessionId) ? 'ACP_WORKSPACE_UNAVAILABLE' : 'METHOD_NOT_ALLOWED'
      throw new RpcError(code, 'Claude Desktop streaming requires a verified writable session.')
    }
    super.assertStreamable(connectionId, sessionId)
    if (process.connected && process.env.XW_NATIVE_HANDOFF === '1') process.send({ type: 'xw-claude-busy', id: sessionId })
  }

  async call(connectionId, input) {
    const id = input?.params?.sessionId
    if (input?.method === 'xw/releaseClaudeInput') {
      const peer = this.peers.get(connectionId)
      if (typeof id !== 'string' || id.length === 0 || id.length > 256 ||
        !peer || this.closed) throw new RpcError('INVALID_MESSAGE', 'Invalid Claude release request.')
      const owner = this.sessionOwners.get(id)
      if (this.sessionBackends.get(id) !== 'claude' || (owner !== undefined && owner !== connectionId)) {
        return { released: false }
      }
      // A second handoff check can follow an automatic stream-close release.
      this.pendingRelease.set(id, owner)
      const stopped = await this.releaseIfIdle(id)
      const released = stopped === true && !this.closed && this.peers.get(connectionId) === peer &&
        this.sessionBackends.get(id) === 'claude' && !this.sessionOwners.has(id) && this.#idle(id)
      const project = this.sessionCwds.get(id)
      if (released && input.params.forDesktop === true && process.connected && process.env.XW_NATIVE_HANDOFF === '1' &&
          !this.desktopOnly && project?.backend === 'claude' && project.cwd &&
          !this.backendInstances.get('claude')?.client.desktop?.has(id)) {
        // Bind the receipt to the Host's verified directory over local IPC.
        // The renderer receives only the receipt and cannot substitute a worktree.
        const receipt = randomUUID()
        process.send({ type: 'xw-claude-idle', id, cwd: project.cwd, receipt })
        return { released, receipt }
      }
      return { released }
    }
    if (typeof id !== 'string') return super.call(connectionId, input)
    if (process.connected && process.env.XW_NATIVE_HANDOFF === '1' && input.method !== 'dsh/sessionHistory') {
      process.send({ type: 'xw-claude-busy', id })
    }
    const key = input.method === 'dsh/sessionHistory' ? id.replace(/^claude:/, '') : id
    return this.#duringCall(key, connectionId, () => super.call(connectionId, input))
  }

  async respond(connectionId, input) {
    const approval = this.approvals.get(input?.requestHandle)
    if (approval?.backend !== 'claude') return super.respond(connectionId, input)
    return this.#duringCall(approval.sessionId, connectionId, () => super.respond(connectionId, input))
  }

  async #duringCall(id, connectionId, call) {
    this.activeCalls.set(id, (this.activeCalls.get(id) ?? 0) + 1)
    try {
      const retiring = this.#retiring.get(id)
      if (retiring) {
        const peer = this.peers.get(connectionId)
        if (!await retiring || this.closed || !peer || this.peers.get(connectionId) !== peer) {
          throw new RpcError('ACP_SESSION_BUSY', 'The Claude session handoff is not complete.')
        }
      }
      return await call()
    } finally {
      const remaining = this.activeCalls.get(id) - 1
      if (remaining) this.activeCalls.set(id, remaining)
      else this.activeCalls.delete(id)
      this.releaseIfIdle(id)
    }
  }

  // Upstream acknowledges as soon as session/load finishes. A Code window
  // can still change during the writer's last disk check. Extend preparation
  // through that check only, keeping all model output on the normal stream.
  #waitForWriter(id, params, task) {
    const owner = this.sessionOwners.get(id)
    const assertCurrent = this.captureCallScope(owner, task.backend)
    const catchUp = this.turnCatchUp.get(id)
    const preparation = { cancelled: false }
    this.preparingPrompts.set(id, preparation)
    const started = Promise.withResolvers()
    this.#promptStarts.set(params, started.promise)
    task.client.onPromptStart(params, {
      start: () => {
        assertCurrent()
        if (preparation.cancelled || this.promptsInProgress.get(id) !== task || this.sessionOwners.get(id) !== owner) {
          throw new RpcError('ACP_SESSION_BUSY', 'The Claude prompt is no longer current.')
        }
        this.preparingPrompts.delete(id)
        started.resolve(true)
      },
      refuse: error => {
        // Only the RPC reports a refusal. Retire this task before the upstream
        // catch can publish prompt_failed, leaving a concurrent retry intact.
        if (this.preparingPrompts.get(id) === preparation) this.preparingPrompts.delete(id)
        if (this.promptsInProgress.get(id) === task) this.promptsInProgress.delete(id)
        if (this.turnCatchUp.get(id) === catchUp) this.turnCatchUp.delete(id)
        if (preparation.cancelled) started.resolve(false)
        else started.reject(error)
      },
    })
  }

  async runPromptInBackground(id, params, task) {
    try {
      if (task.backend === 'claude' && task.client.desktop && task.client.onPromptStart) this.#waitForWriter(id, params, task)
      return await super.runPromptInBackground(id, params, task)
    } finally {
      this.releaseIfIdle(id)
    }
  }

  dropPeer(connectionId) {
    const held = [...this.sessionOwners].filter(([id, owner]) => owner === connectionId && this.sessionBackends.get(id) === 'claude')
    super.dropPeer(connectionId)
    for (const [id] of held) {
      this.pendingRelease.set(id, undefined)
      this.releaseIfIdle(id)
    }
  }

  #idle(id) {
    return !this.activeCalls.has(id) && !this.promptsInProgress.has(id) &&
      ![...this.approvals.values()].some(request => request.sessionId === id)
  }

  releaseIfIdle(id) {
    if (!this.pendingRelease.has(id)) return false
    const owner = this.pendingRelease.get(id)
    if (this.sessionOwners.get(id) !== owner || this.sessionBackends.get(id) !== 'claude' ||
        [...this.peers.values()].some(peer => peer.hasStreamFor(id))) {
      this.pendingRelease.delete(id)
      return false
    }
    if (!this.#idle(id)) return false
    this.pendingRelease.delete(id)
    this.sessionPermissions.delete(id)
    this.sessionOwners.delete(id)
    const retiring = this.#retiring.get(id)
    if (retiring) return retiring
    const client = this.backendInstances.get('claude')?.client
    if (!client?.releaseSession) return true
    const stop = client.releaseSession(id).then(() => true, () => false).finally(() => this.#retiring.delete(id))
    this.#retiring.set(id, stop)
    return stop
  }
}
