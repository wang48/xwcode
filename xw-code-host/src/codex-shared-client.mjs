import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import WebSocket from 'ws'
import { CodexAppServerClient, CodexAppServerError } from '../vendor/ds-harness-remote/dist/codex/app-server.js'
import { PLUGIN_VERSION } from '../vendor/ds-harness-remote/dist/version.js'

function loopbackEndpoint(value) {
  let url
  try { url = new URL(value) } catch { /* Report all malformed settings consistently. */ }
  if (url?.hostname === 'localhost') url.hostname = '127.0.0.1'
  if (!url || !['ws:', 'wss:'].includes(url.protocol) ||
      (!/^127\.\d+\.\d+\.\d+$/.test(url.hostname) && url.hostname !== '[::1]') ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new CodexAppServerError('CODEX_SHARED_CONFIG', 'Expected a loopback Codex WebSocket endpoint.')
  }
  return url
}

// Use the same JSON-RPC dispatcher, request timeouts, approval handlers and
// sanitized upstream errors as the private stdio client. Only framing and
// ownership of the underlying transport differ.
export class SharedCodexAppServerClient extends CodexAppServerClient {
  constructor(endpoint, tokenFile, logger) {
    super(undefined, logger)
    this.endpoint = endpoint
    this.tokenFile = tokenFile
  }

  async startOnce() {
    const url = loopbackEndpoint(this.endpoint)
    if (!this.tokenFile || !isAbsolute(this.tokenFile)) {
      throw new CodexAppServerError('CODEX_SHARED_CONFIG', 'Expected an absolute Codex capability token file path.')
    }
    let token
    try { token = (await readFile(this.tokenFile, 'utf8')).trim() } catch { /* Keep local paths private. */ }
    if (!token || !/^[\x21-\x7e]{1,8192}$/.test(token)) {
      throw new CodexAppServerError('CODEX_SHARED_CONFIG', 'The Codex capability token file could not be used.')
    }
    if (this.closed) throw new CodexAppServerError('CODEX_CLOSED', 'Codex connection was closed.')

    const socket = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + token },
      handshakeTimeout: 10_000, maxPayload: 288 * 1024 * 1024, perMessageDeflate: false,
    })
    this.failureNotified = false
    this.socket = socket
    socket.on('message', (data, binary) => {
      if (this.closed || socket !== this.socket) return
      if (binary) this.handleProcessFailure('CODEX_INVALID_RESPONSE')
      else this.handleLine(data)
    })
    socket.on('error', () => { /* ws follows errors with close. */ })
    socket.once('close', () => {
      if (!this.closed && this.socket === socket) this.handleProcessFailure('CODEX_SHARED_DISCONNECTED')
    })
    try {
      await once(socket, 'open')
      await this.request('initialize', {
        clientInfo: { name: 'xw_code_host', title: 'XW Code Host', version: PLUGIN_VERSION },
        capabilities: { experimentalApi: true, mcpServerOpenaiFormElicitation: false },
      }, 15_000)
      this.write({ method: 'initialized', params: {} })
      this.ready = true
      this.logger?.info('Connected to shared Codex App Server')
    } catch (error) {
      socket.terminate()
      if (error instanceof CodexAppServerError) throw error
      throw new CodexAppServerError('CODEX_SHARED_CONNECT_FAILED', 'Could not connect to the configured shared Codex App Server.')
    }
  }

  write(message) {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      throw new CodexAppServerError('CODEX_UNAVAILABLE', 'The shared Codex connection is unavailable.')
    }
    this.socket.send(JSON.stringify(message))
  }

  handleProcessFailure(code) {
    this.ready = false
    const socket = this.socket
    this.socket = undefined
    socket?.terminate()
    this.failPending(new CodexAppServerError(code, 'The shared Codex connection was lost.'))
    if (!this.closed) this.notifyUnavailable(code)
  }

  async close() {
    await super.close()
    this.socket?.terminate()
    this.socket = undefined
  }
}
