import { AcpRemoteGateway as UpstreamGateway } from '../vendor/ds-harness-remote/dist/acp/gateway.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { randomUUID } from 'node:crypto'

// Only the authenticated holder can volunteer its own idle Claude conversation.
// Subsequent writers still use the normal ACP claim and workspace checks.
export class AcpRemoteGateway extends UpstreamGateway {
  pendingRelease = new Map()
  activeCalls = new Map()
  promptIds = new WeakMap()
  #replaySweep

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

  close() {
    this.#stopReplaySweep()
    return super.close()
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
      if (typeof id !== 'string' || id.length === 0 || id.length > 256 ||
        !this.peers.has(connectionId) || this.closed) throw new RpcError('INVALID_MESSAGE', 'Invalid Claude release request.')
      if (this.sessionOwners.get(id) === connectionId && this.sessionBackends.get(id) === 'claude') {
        this.pendingRelease.set(id, connectionId)
        this.releaseIfIdle(id)
      }
      return {}
    }
    if (typeof id !== 'string') return super.call(connectionId, input)
    this.activeCalls.set(id, (this.activeCalls.get(id) ?? 0) + 1)
    try {
      return await super.call(connectionId, input)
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
    super.dropPeer(connectionId)
    for (const [id, owner] of this.pendingRelease) if (owner === connectionId) this.pendingRelease.delete(id)
  }

  releaseIfIdle(id) {
    const owner = this.pendingRelease.get(id)
    if (owner === undefined) return
    if (this.sessionOwners.get(id) !== owner || this.sessionBackends.get(id) !== 'claude' || this.peers.get(owner)?.hasStreamFor(id)) {
      this.pendingRelease.delete(id)
      return
    }
    if (this.activeCalls.has(id) || this.promptsInProgress.has(id) ||
      [...this.approvals.values()].some(request => request.sessionId === id)) return
    this.pendingRelease.delete(id)
    this.sessionPermissions.delete(id)
    this.sessionOwners.delete(id)
  }
}
