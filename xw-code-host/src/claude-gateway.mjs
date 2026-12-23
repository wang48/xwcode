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
  #replaySweep

  constructor(config, logger, createAcp, ...rest) {
    super(config, logger, createAcp, ...rest)
    if (createAcp) return
    const upstream = this.createAcp
    this.createAcp = (binary, targetLogger, backend) => backend.id === 'claude'
      ? new ClaudeWriters(binary, targetLogger, undefined, { args: backend.args, cwd: backend.cwd })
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
      if (released && input.params.forDesktop === true && process.connected && process.env.XW_NATIVE_HANDOFF === '1') {
        // A local launch requires matching evidence from the owning Host process
        // and from the encrypted client session. Neither side alone can launch.
        const receipt = randomUUID()
        process.send({ type: 'xw-claude-idle', id, receipt })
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

  async runPromptInBackground(id, params, task) {
    try {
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
