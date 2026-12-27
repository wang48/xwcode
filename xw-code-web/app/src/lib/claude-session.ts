import type { AgentAcpClient } from '@dsh-remote/client-core'
import type { AgentAcpFrameData } from '@dsh-remote/protocol'
import type { ChatEvent, ChatMessage } from './types.js'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function claudeFailureMessage(code: unknown): string {
  switch (code) {
    case 'CURSOR_REQUEST_TIMEOUT':
    case 'CLAUDE_UPSTREAM_TIMEOUT': return 'Claude 请求超时。请检查主机访问 Claude 服务的网络连接，再重新发送。'
    case 'CLAUDE_NETWORK_ERROR': return '主机无法连接 Claude 服务，请检查网络后重试。'
    case 'CLAUDE_AUTH_REQUIRED': return 'Claude 登录已失效，请在主机上重新登录 Claude。'
    case 'CLAUDE_USAGE_LIMIT': return 'Claude 额度已用尽或请求过于频繁，请检查账户用量后重试。'
    case 'CLAUDE_ACCESS_DENIED': return 'Claude 服务拒绝了此请求，请在主机上检查账号和模型访问权限。'
    default: return 'Claude 未完成这次请求。请在主机上检查 Claude 的登录状态和网络连接。'
  }
}

/** One selected conversation, one ACP stream and its connection-scoped permission handles. */
export class ClaudeSession {
  private stream?: Awaited<ReturnType<AgentAcpClient['openStream']>>
  private pending = new Map<string, ChatMessage>()
  private rejectOnce = new Set<string>()
  private foreground = true
  running = false
  private controller = new AbortController()
  private closed = false
  private connecting?: Promise<void>
  private retiring?: Promise<void>

  constructor(readonly id: string, private nativeId: string, private acp: AgentAcpClient,
    private emit: (event: ChatEvent) => void, private readonly textOnly = false) {}

  async connect(): Promise<void> {
    await this.retiring
    if (this.closed) throw this.controller.signal.reason
    if (this.stream) return
    if (!this.connecting) this.connecting = this.open().finally(() => { this.connecting = undefined })
    return this.connecting
  }

  private async open(): Promise<void> {
    // A remote stream can end while its Host connection and selection survive.
    // Retire only this stream. A subsequent explicit prompt gets a fresh signal.
    this.controller = new AbortController()
    const { signal } = this.controller
    const current = () => !signal.aborted && this.controller.signal === signal
    const stream = await this.acp.openStream(this.nativeId, event => {
      if (current()) this.frame(event)
    }, () => {
      if (!current()) return
      this.controller.abort()
      for (const handle of this.pending.keys()) void this.acp.respond(handle, 'cancel').catch(() => {})
      if (this.running) {
        this.failedNotice('Claude 的实时连接已断开，请重新打开会话查看进度。')
        this.ended(true)
      } else {
        this.pending.clear()
        this.rejectOnce.clear()
        void this.stopListening()
      }
    }, signal)
    if (signal.aborted) { await stream.close(); signal.throwIfAborted() }
    this.stream = stream
  }

  async prompt(text: string, selection?: AbortSignal): Promise<void> {
    if (this.running) throw new Error('Claude 正在处理上一条消息。')
    await this.connect()
    const signal = this.controller.signal
    // A catalog refresh can invalidate the selection during either round trip.
    // Only the stream signal controls execution once we dispatch the prompt.
    const checkSelection = () => {
      signal.throwIfAborted()
      if (selection?.aborted) {
        void this.stopListening()
        selection.throwIfAborted()
      }
    }
    checkSelection()
    // This mobile surface only supports explicit, one-time reviews. A preset left by
    // another client must never cause the gateway to silently approve this turn.
    if (!this.textOnly) {
      await this.acp.selectPermission(this.nativeId, 'claude', 'workspace-write', signal)
      checkSelection()
    }
    this.running = true
    this.emit({ type: 'session/updated', sessionId: this.id, running: true })
    try {
      const result = await this.acp.prompt(this.nativeId, text, signal, [], 'claude')
      if (record(result) && result.accepted === false) throw new Error('Claude 未接收这条消息，草稿已保留。')
    } catch (error) {
      if (!signal.aborted && this.controller.signal === signal && this.running) this.ended(true)
      throw error
    }
  }

  async cancel(): Promise<void> {
    await this.connect()
    await this.acp.cancel(this.nativeId, this.controller.signal)
  }

  async respond(handle: string, allow: boolean): Promise<void> {
    const message = this.pending.get(handle)
    if (!message || this.controller.signal.aborted || (allow && !message.claudePermission?.canAllow)) {
      throw new Error('这项 Claude 权限请求已失效。')
    }
    this.pending.delete(handle)
    const canReject = this.rejectOnce.delete(handle)
    try {
      await this.acp.respond(handle, allow ? 'allow-once' : canReject ? 'reject-once' : 'cancel', undefined, this.controller.signal)
      this.resolved(message, allow ? '已允许一次' : '已拒绝')
    } catch (error) {
      this.resolved(message, '请求已失效')
      throw error
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.controller.abort()
    const handles = [...this.pending.keys()]
    this.pending.clear()
    this.rejectOnce.clear()
    await Promise.allSettled(handles.map(handle => this.acp.respond(handle, 'cancel')))
    await this.stopListening()
  }

  private stopListening(): Promise<void> {
    if (this.retiring) return this.retiring
    const stream = this.stream
    // Browsing a text-only Host (including its read-only CLI rows) never took input.
    if (this.textOnly && !stream) return Promise.resolve()
    this.stream = undefined
    this.retiring = (async () => {
      await stream?.close()
      await this.acp.call('xw/releaseClaudeInput', { sessionId: this.nativeId }).catch(() => {})
    })().finally(() => { this.retiring = undefined })
    return this.retiring
  }

  setForeground(foreground: boolean): void {
    this.foreground = foreground
    if (!foreground) {
      for (const handle of this.pending.keys()) void this.respond(handle, false).catch(() => {})
    }
  }

  private frame({ frame }: AgentAcpFrameData): void {
    const params = frame.params
    if (!record(params) || params.sessionId !== this.nativeId) return
    if (frame.method === 'session/request_permission') {
      const handle = params.requestHandle
      if (typeof handle !== 'string' || !handle || this.pending.has(handle)) return
      if (this.textOnly || !this.foreground) {
        void this.acp.respond(handle, 'cancel').catch(() => {})
        return
      }
      const tool = record(params.toolCall) ? params.toolCall : undefined
      const title = typeof tool?.title === 'string' ? tool.title.trim() : ''
      const details = tool?.rawInput === undefined ? '' : JSON.stringify(tool.rawInput, null, 2)
      const canAllow = !!title && Array.isArray(params.options) && params.options.some(option =>
        record(option) && option.kind === 'allow_once' && typeof option.optionId === 'string')
      if (Array.isArray(params.options) && params.options.some(option => record(option) && option.kind === 'reject_once')) {
        this.rejectOnce.add(handle)
      }
      const message: ChatMessage = { id: this.id + ':permission:' + handle, role: 'notice', noticeKind: 'claude-permission',
        text: [title || '工具未提供操作说明', details].filter(Boolean).join('\n'), claudePermission: { handle, canAllow } }
      this.pending.set(handle, message)
      this.emit({ type: 'message/added', sessionId: this.id, message })
      return
    }
    if (frame.method !== 'session/update' || !record(params.update)) return
    const update = params.update
    const kind = update.sessionUpdate
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      if (record(update.content) && update.content.type === 'text' && typeof update.content.text === 'string') {
        this.emit({ type: 'assistant/delta', sessionId: this.id, text: update.content.text,
          kind: kind === 'agent_thought_chunk' ? 'reasoning' : 'text' })
      }
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (typeof update.toolCallId !== 'string') return
      const message: ChatMessage = { id: this.id + ':tool:' + update.toolCallId, role: 'tool', toolCallId: update.toolCallId,
        text: typeof update.title === 'string' ? update.title : 'Claude 工具',
        toolState: update.status === 'completed' ? 'completed' : update.status === 'failed' ? 'failed' : 'running' }
      this.emit({ type: 'message/updated', sessionId: this.id, message })
    } else if (kind === 'prompt_completed' || kind === 'prompt_failed') {
      if (kind === 'prompt_failed') this.failedNotice(claudeFailureMessage(update.code))
      this.ended(kind === 'prompt_failed')
    }
  }

  private resolved(message: ChatMessage, result: string): void {
    this.emit({ type: 'message/updated', sessionId: this.id,
      message: { ...message, claudePermission: undefined, noticeSummary: result } })
  }

  private failedNotice(text: string): void {
    const message: ChatMessage = { id: this.id + ':error:' + Date.now(), role: 'notice', noticeKind: 'claude-error', text }
    this.emit({ type: 'message/added', sessionId: this.id, message })
  }

  private ended(failed: boolean): void {
    this.running = false
    for (const message of this.pending.values()) this.resolved(message, '请求已结束')
    this.pending.clear()
    this.rejectOnce.clear()
    void this.stopListening()
    this.emit({ type: 'assistant/done', sessionId: this.id, ...(failed ? { failed: true } : {}), turnCompletedAt: Date.now() })
    this.emit({ type: 'session/updated', sessionId: this.id, running: false })
  }
}
