/** Line-delimited JSON-RPC 2.0 peer over a child process' stdio (Codex / ACP). */
import type { ChildProcess } from 'node:child_process'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface JsonRpcPeerOptions {
  label: string
  defaultTimeoutMs?: number
  /** Called for server→client notifications (no response expected). */
  onNotification?: (method: string, params: unknown) => void
  /** Called for server→client requests; returning a value sends a response. */
  onRequest?: (method: string, params: unknown) => unknown
}

export class JsonRpcPeer {
  private buffer = ''
  private readonly pending = new Map<number, PendingRequest>()
  private nextId = 1
  private closed = false
  private readonly stderrTail: string[] = []

  constructor(
    private readonly child: ChildProcess,
    private readonly options: JsonRpcPeerOptions,
  ) {
    // A pipe can split a UTF-8 character between two reads.
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => this.consume(chunk))
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      const text = chunk.trim()
      if (text.length > 0) {
        this.stderrTail.push(text.slice(0, 1_000))
        if (this.stderrTail.length > 20) this.stderrTail.shift()
      }
    })
    // A broken pipe emits on stdin itself, even after its write callback or close().
    child.stdin?.on('error', error => this.stop(error))
    child.on('error', error => this.failAll(new Error(`${this.options.label} failed: ${error.message}`)))
    child.on('close', (code, signal) => {
      if (this.closed) return
      this.closed = true
      const detail = this.stderrTail.at(-1)
      this.failAll(new Error(
        `${this.options.label} exited (code ${code ?? 'null'}${signal === null ? '' : `, signal ${signal}`})`
        + (detail === undefined ? '' : `: ${detail}`),
      ))
    })
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`${this.options.label} is closed.`))
    const id = this.nextId++
    const limit = timeoutMs ?? this.options.defaultTimeoutMs ?? 60_000
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${this.options.label} did not answer ${method} within ${limit} ms.`))
      }, limit)
      timer.unref?.()
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return
    this.write({ jsonrpc: '2.0', method, params })
  }

  /** Ask for a response, but treat "method not found" as an expected absence. */
  async requestOptional<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T | undefined> {
    try {
      return await this.request<T>(method, params, timeoutMs)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/method not found|not supported|unknown method|unknown variant|-32601/iu.test(message)) return undefined
      throw error
    }
  }

  close(): void {
    this.stop(new Error(`${this.options.label} was closed.`))
  }

  private stop(error: Error): void {
    if (this.closed) return
    this.closed = true
    this.failAll(error)
    try { this.child.stdin?.end() } catch {}
    try { this.child.kill('SIGTERM') } catch {}
  }

  private write(message: Record<string, unknown>): void {
    if (this.closed) return
    try {
      this.child.stdin?.write(`${JSON.stringify(message)}\n`, error => {
        if (error) this.stop(error)
      })
    } catch (error) {
      this.failAll(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private consume(text: string): void {
    this.buffer += text
    for (;;) {
      const newline = this.buffer.indexOf('\n')
      if (newline < 0) break
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (line.length === 0) continue
      let message: unknown
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      this.handleMessage(message)
    }
  }

  private handleMessage(message: unknown): void {
    if (!isRecord(message)) return
    // Each direction allocates its own request IDs. A call from the adapter
    // can have exactly the same ID as a request we are still waiting for.
    if (typeof message.method !== 'string') {
      if (typeof message.id !== 'number' || (!isRecord(message.error) && !('result' in message))) return
      const pending = this.pending.get(message.id)
      if (pending === undefined) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (isRecord(message.error)) {
        const errorMessage = typeof message.error.message === 'string' ? message.error.message : JSON.stringify(message.error)
        pending.reject(new Error(`${this.options.label} error: ${errorMessage}`))
      } else {
        pending.resolve(message.result)
      }
      return
    }
    if (isRecord(message.params) && message.params.__request === true) {
      const response = this.options.onRequest?.(message.method, message.params)
      if (typeof message.id === 'number' || typeof message.id === 'string') {
        this.write({ jsonrpc: '2.0', id: message.id, result: response ?? null })
      }
      return
    }
    // ACP agents send JSON-RPC requests with an id; answer with a safe default.
    if (message.id !== undefined) {
      const response = this.options.onRequest?.(message.method, message.params)
      if (response === undefined) {
        this.write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Unsupported request: ${message.method}` } })
      } else {
        this.write({ jsonrpc: '2.0', id: message.id, result: response })
      }
      return
    }
    this.options.onNotification?.(message.method, message.params)
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
