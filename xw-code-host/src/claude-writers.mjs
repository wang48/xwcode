import { ClaudeAcpClient } from '../vendor/ds-harness-remote/dist/acp/adapters/claude-process.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { hasClaudeWriter, isNativeClaudeId, claudeTranscriptVersion } from '../../xw-code-desktop/src/claude-native-session.cjs'

// The pinned Claude client caches session/load AND shares its underlying ACP
// process. Clearing only the JS cache can't release the adapter's live query.
// Keep its catalog and isolated history reader, but give each writer its own
// process so an idle handoff can discard exactly one in-memory conversation.
export class ClaudeWriters extends ClaudeAcpClient {
  #processes = new Set()
  #selectedModels = new Map()

  async call(method, params, timeout) {
    if (this.shuttingDown) throw new RpcError('ACP_CLOSED', 'Claude ACP is closed.')
    if (method === 'session/new') {
      this.checkSessionLimit()
      this.pendingNew++
      try { return await this.#open(method, params, timeout) } finally { this.pendingNew-- }
    }
    const id = params?.sessionId
    if (!id) return super.call(method, params, timeout)
    const writer = this.live.get(id)
    if (method === 'session/load') {
      if (writer) {
        if (writer.cwd !== params.cwd) throw new RpcError('ACP_WORKSPACE_UNAVAILABLE', 'The Claude workspace changed.')
        return writer.result
      }
      if (this.loads.has(id)) {
        const result = await this.loads.get(id)
        if (this.live.get(id)?.cwd !== params.cwd) throw new RpcError('ACP_WORKSPACE_UNAVAILABLE', 'The Claude workspace changed.')
        return result
      }
      this.checkSessionLimit()
      const load = this.#open(method, params, timeout)
      this.loads.set(id, load)
      try { return await load } finally { this.loads.delete(id) }
    }
    if (!writer) throw new RpcError('ACP_SESSION_NOT_LOADED', 'Load the Claude session first.')
    if (method === 'session/prompt') writer.fresh = false
    const result = await writer.client.call(method, params, timeout)
    if (method === 'dsh/selectModel') writer.model = { model: params.model, reasoningEffort: params.reasoningEffort }
    return result
  }

  async #open(method, params, timeout) {
    let id = params.sessionId
    let version
    if (method === 'session/load') {
      version = await claudeTranscriptVersion(id, params.cwd)
      if (!version) {
        throw new RpcError('ACP_WORKSPACE_UNAVAILABLE', 'The local Claude Code session and workspace could not be verified.')
      }
      if (await hasClaudeWriter(id).catch(() => true)) {
        throw new RpcError('session/writer-held', 'The Claude Code session already has an active writer.')
      }
    }
    if (this.shuttingDown) throw new RpcError('ACP_CLOSED', 'Claude ACP is closed.')
    const client = this.makeClient()
    this.#processes.add(client)
    // Request IDs are only unique within a process. Keep this routing token
    // strictly internal: peers receive the gateway's opaque approval handles.
    client.onInbound(message => {
      if (!this.#processes.has(client) || (id && message.params?.sessionId !== id)) return
      const inbound = message.kind === 'request' ? { ...message, id: { client, id: message.id } } : message
      for (const handler of this.inboundHandlers) handler(inbound)
    })
    client.onUnavailable(() => {
      if (this.live.get(id)?.client === client) this.live.delete(id)
      this.#processes.delete(client)
    })
    try {
      await client.start()
      if (version && (await hasClaudeWriter(id).catch(() => true) ||
          await claudeTranscriptVersion(id, params.cwd) !== version)) {
        throw new RpcError('session/writer-held', 'The Claude Code session changed during handoff.')
      }
      const result = await client.call(method, params, timeout)
      id ??= result?.sessionId
      this.assertLoaded(result, id)
      if (!isNativeClaudeId(id) || this.live.has(id) || !client.isReady()) {
        throw new RpcError('ACP_INVALID_SESSION', 'The local Claude session could not be confirmed.')
      }
      const writer = { client, result, cwd: params.cwd, fresh: method === 'session/new' }
      // Web releases immediately after an explicit model change. Reapply only
      // that choice, never the old query, and only on an unchanged transcript.
      const selection = this.#selectedModels.get(id)
      this.#selectedModels.delete(id)
      if (selection && selection.version === version) {
        const { model, reasoningEffort } = selection.model
        await client.call('dsh/selectModel', { sessionId: id, model })
        if (reasoningEffort) await client.call('dsh/selectModel', { sessionId: id, model, reasoningEffort })
        writer.model = selection.model
      }
      this.live.set(id, writer)
      return result
    } catch (error) {
      this.#processes.delete(client)
      await client.close()
      throw error
    }
  }

  respond(token, result) {
    return token?.client ? token.client.respond(token.id, result) : super.respond(token, result)
  }

  respondError(token, code, message) {
    return token?.client ? token.client.respondError(token.id, code, message) : super.respondError(token, code, message)
  }

  async releaseSession(id) {
    const writer = this.live.get(id)
    // session/new is immediately released by the Web client, but a blank
    // session isn't resumable on disk until the first prompt.
    if (!writer || writer.fresh) return
    this.live.delete(id)
    this.#processes.delete(writer.client)
    await writer.client.close()
    if (writer.model) {
      const version = await claudeTranscriptVersion(id, writer.cwd)
      if (version && !this.shuttingDown) this.#selectedModels.set(id, { version, model: writer.model })
    }
  }

  async close() {
    this.#selectedModels.clear()
    const processes = [...this.#processes]
    this.#processes.clear()
    await Promise.all([super.close(), ...processes.map(client => client.close())])
  }
}
