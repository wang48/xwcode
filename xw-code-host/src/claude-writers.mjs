import { ClaudeAcpClient } from '../vendor/ds-harness-remote/dist/acp/adapters/claude-process.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { ClaudeDesktopCatalog } from './claude-desktop.mjs'
import { DesktopTextTurns } from './claude-desktop-text.mjs'
import { hasClaudeWriter, isNativeClaudeId, claudeTranscriptVersion } from '../../xw-code-desktop/src/claude-native-session.cjs'

// Summarize the existing authorized scan to the parent process only. A closed
// settings window or a shutting-down parent must not affect the catalog RPC.
function reportDesktopCatalog(summary) {
  if (process.env.XW_NATIVE_HANDOFF === '1' && process.connected) {
    process.send({ type: 'xw-claude-catalog', ...summary }, () => {})
  }
}

// The pinned Claude client caches session/load AND shares its underlying ACP
// process. Clearing only the JS cache can't release the adapter's live query.
// Keep its catalog and isolated history reader, but give each writer its own
// process so an idle handoff can discard exactly one in-memory conversation.
export class ClaudeWriters extends ClaudeAcpClient {
  #processes = new Set()
  #selectedModels = new Map()
  #text
  #prepared = new Map()
  #promptChecks = new WeakMap()

  // The pinned gateway passes the parsed params object through to call(). Keep
  // the handoff local to this request, never in the peer's data or ACP payload.
  onPromptStart(params, check) {
    this.#promptChecks.set(params, check)
  }

  constructor(binary, logger, spawnAcp, options = {}) {
    super(binary, logger, spawnAcp, options)
    this.desktopMode = options.desktopMode
    if (this.desktopMode) this.desktop = new ClaudeDesktopCatalog(options.desktopOptions, reportDesktopCatalog)
    if (this.desktopMode === 'text') this.#text = new DesktopTextTurns(binary)
  }

  get desktopOnly() { return this.desktopMode === 'text' || this.desktopMode === 'read' }

  async start() {
    if (!this.desktopOnly) {
      try { return await super.start() } catch (error) {
        if (!this.desktop || this.shuttingDown) throw error
        // The desktop index is independent of adapter startup. Never silently
        // switch the user's write mechanism after a failed authentication.
        this.desktopMode = 'read'
      }
    }
    this.ready = !this.shuttingDown
  }

  async history(id, cwd) {
    if (!this.desktop) return super.history(id, cwd)
    if (this.desktopOnly || await this.desktop.hasForHistory(id)) return this.desktop.history(id, cwd)
    const events = await super.history(id, cwd)
    // A Code tab can appear while the adapter replays the session, even if
    // the phone has not refreshed the sidebar yet. Drop the old replay then.
    return await this.desktop.hasForHistory(id) ? this.desktop.history(id, cwd) : events
  }

  async #textCall(method, params) {
    const id = params.sessionId
    if (method === 'session/cancel') {
      this.#prepared.delete(id)
      return this.#text.cancel(id)
    }
    if (method === 'session/load') {
      if (!this.#prepared.has(id) && this.#prepared.size >= 30) throw new RpcError('ACP_PROCESS_LIMIT', 'Too many Claude sessions.')
      const local = await this.desktop.verify(id, params.cwd, true)
      if (this.shuttingDown) throw new RpcError('ACP_CLOSED', 'Claude is closed.')
      this.#prepared.set(id, { cwd: params.cwd, version: local.version })
      return { sessionId: id }
    }
    throw new RpcError('METHOD_NOT_ALLOWED', 'Only existing Claude Desktop sessions can receive text.')
  }

  async #prompt(params, timeout) {
    const id = params.sessionId
    const check = this.#promptChecks.get(params)
    this.#promptChecks.delete(params)
    const writers = this.#text ? this.#prepared : this.live
    const writer = writers.get(id)
    try {
      if (this.shuttingDown) throw new RpcError('ACP_CLOSED', 'Claude ACP is closed.')
      if (!writer) throw new RpcError(this.#text ? 'METHOD_NOT_ALLOWED' : 'ACP_SESSION_NOT_LOADED', 'Load the Claude session first.')
      const current = this.#text ? await this.desktop.verify(id, writer.cwd, true)
        : await this.desktop.verifyAcpWriter(id, writer.cwd)
      if (writers.get(id) !== writer || (current && current.version !== writer.version)) {
        if (!check && this.#text && writers.get(id) !== writer) return { stopReason: 'cancelled' }
        throw new RpcError('session/writer-held', 'The Claude Desktop session changed during handoff.')
      }
      check?.start()
    } catch (error) {
      check?.refuse(error)
      throw error
    }
    // No await between the final guard and dispatch. From here on failures
    // belong to the accepted turn, even if the adapter throws synchronously.
    if (this.#text) {
      this.#prepared.delete(id)
      return this.#text.prompt(id, writer.cwd, params.prompt, message => {
        for (const handler of this.inboundHandlers) handler(message)
      })
    }
    writer.fresh = false
    return writer.client.call('session/prompt', params, timeout)
  }

  async call(method, params, timeout) {
    if (method === 'session/prompt' && this.desktop && this.desktopMode !== 'read') return this.#prompt(params, timeout)
    if (this.shuttingDown) throw new RpcError('ACP_CLOSED', 'Claude ACP is closed.')
    if (method === 'session/list' && this.desktop) {
      const page = this.desktopOnly ? { sessions: [] } : await super.call(method, params, timeout)
      return this.desktop.merge(page, params)
    }
    if (this.desktopMode === 'read') throw new RpcError('METHOD_NOT_ALLOWED', 'Claude Desktop history is read-only.')
    if (this.#text) return this.#textCall(method, params)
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
      const desktop = await this.desktop?.verifyAcpWriter(id, params.cwd)
      version = desktop?.version ?? await claudeTranscriptVersion(id, params.cwd, this.desktop?.options)
      if (!version) {
        throw new RpcError('ACP_WORKSPACE_UNAVAILABLE', 'The local Claude Code session and workspace could not be verified.')
      }
      if (!desktop && await hasClaudeWriter(id, this.desktop?.options).catch(() => true)) {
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
      if (version && (await hasClaudeWriter(id, this.desktop?.options).catch(() => true) ||
          await claudeTranscriptVersion(id, params.cwd, this.desktop?.options) !== version)) {
        throw new RpcError('session/writer-held', 'The Claude Code session changed during handoff.')
      }
      const result = await client.call(method, params, timeout)
      id ??= result?.sessionId
      this.assertLoaded(result, id)
      if (!isNativeClaudeId(id) || this.live.has(id) || !client.isReady()) {
        throw new RpcError('ACP_INVALID_SESSION', 'The local Claude session could not be confirmed.')
      }
      const writer = { client, result, cwd: params.cwd, version, fresh: method === 'session/new' }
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
    this.#prepared.delete(id)
    const writer = this.live.get(id)
    // session/new is immediately released by the Web client, but a blank
    // session isn't resumable on disk until the first prompt.
    if (!writer || writer.fresh) return
    this.live.delete(id)
    this.#processes.delete(writer.client)
    await writer.client.close()
    if (writer.model) {
      const version = await claudeTranscriptVersion(id, writer.cwd, this.desktop?.options)
      if (version && !this.shuttingDown) this.#selectedModels.set(id, { version, model: writer.model })
    }
  }

  async close() {
    this.#selectedModels.clear()
    this.#prepared.clear()
    const processes = [...this.#processes]
    this.#processes.clear()
    await Promise.all([super.close(), this.#text?.close(), ...processes.map(client => client.close())])
  }
}
