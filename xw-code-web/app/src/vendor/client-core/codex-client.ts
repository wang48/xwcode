import type {
  CodexAppFrameData,
  CodexAppStreamClosedData,
  CodexAppTransferCommitResult,
  CodexAppTransferReadResult,
} from '@dsh-remote/protocol'
import {
  CODEX_APP_TRANSFER_CHUNK_BYTES,
  MAX_CODEX_APP_TRANSFER_BYTES,
} from '@dsh-remote/protocol'
import type { RemoteClientCore } from './index.js'
import { createRemoteId, RemoteGatewayError } from './remote-gateway.js'

export type AgentBackend = 'harness' | 'codex'

export interface DisplaySession {
  id: string
  backend: AgentBackend
  nativeId: string
  sessionTreeId?: string
  title?: string
  preview?: string
  cwd?: string
  /** Model reported by the CodeX Thread or its most recent Turn. */
  model?: string
  reasoningEffort?: string
  serviceTier?: string | null
  createdAt: number
  updatedAt: number
  status: 'idle' | 'running' | 'waiting' | 'failed'
  archived?: boolean
  pinned?: boolean
}

export interface CodexCwdWorkspace {
  id: string
  name: string
  path: string
  position: number
  createdAt: number
  updatedAt: number
}

export interface DisplayImage {
  uri: string
  name?: string
}

export interface DisplayHistoryItem {
  id: string
  sessionId: string
  backend: AgentBackend
  kind: 'message' | 'tool' | 'file-change' | 'approval' | 'status' | 'error' | 'unknown'
  assistantPhase?: 'commentary' | 'final_answer'
  turnStartedAt?: number
  turnCompletedAt?: number
  turnDurationMs?: number
  /** Only the opening userMessage can use the turn start as its send time. */
  initialPrompt?: true
  role?: 'user' | 'assistant'
  text?: string
  /** Kept separate from streaming text until projected into the transcript. */
  questions?: unknown
  delivery?: string
  clipboardFiles?: string[]
  images?: DisplayImage[]
  status?: 'running' | 'completed' | 'failed' | 'declined'
  createdAt?: number
  nativeRef: {
    threadId?: string
    turnId?: string
    itemId?: string
    requestHandle?: string
  }
  details?: Record<string, unknown>
  usageLimit?: CodexUsageLimit
}

export interface CodexUsageLimit {
  /** Unix milliseconds when provided as a structured value by the Host. */
  resetsAt?: number
  /** Restricted retry date/time text explicitly reported by Codex. */
  retryAtText?: string
}

export function codexUsageLimit(error: unknown): CodexUsageLimit | undefined {
  if (!isRecord(error)) return undefined
  // TurnError, JSON-RPC error.data and the underlying HTTP error body use
  // different envelopes. A numeric JSON-RPC/HTTP code alone is ambiguous.
  const data = isRecord(error.data) ? error.data : undefined
  const details = [data?.error, data, error.error, error].filter(isRecord)
  const codes = details.flatMap(row => [row.codexErrorInfo, row.codex_error_info, row.code, row.type])
    .filter(code => code != null && typeof code !== 'number')
  const messages = details.map(row => row.message).filter((value): value is string => typeof value === 'string')
  const classified = codes.some(code => typeof code === 'string' &&
    /^(?:usageLimitExceeded|usage_limit_(?:reached|exceeded)|CODEX_USAGE_LIMIT_EXCEEDED)$/i.test(code))
  if (!classified && (codes.length || !messages.some(message => /^you(?:['’]ve| have) hit your usage limit\b/i.test(message.trim())))) return undefined
  const resetsAt = details.map(row => normalizeTimestamp(row.resetsAt ?? row.resets_at)).find(time => time > 0)
  if (resetsAt && Number.isFinite(new Date(resetsAt).getTime())) return { resetsAt }
  // Never copy arbitrary diagnostics, links, or credentials into the transcript.
  const retryPattern = /\btry again at ((?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?,\s+\d{4}\s+)?(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[AP]M)?)\s*[.!]?\s*$/i
  const retry = messages.map(message => retryPattern.exec(message)).find(match => match !== null)
  return retry ? { retryAtText: retry[1].replace(/\s+/g, ' ') } : {}
}

function quotaItem(threadId: string, turnId: string, usageLimit: CodexUsageLimit): DisplayHistoryItem {
  const sessionId = `codex:${threadId}`
  return { id: `${sessionId}:${turnId}:usage-limit`, sessionId, backend: 'codex', kind: 'error',
    status: 'failed', nativeRef: { threadId, turnId }, usageLimit }
}

export interface CodexThreadListPage {
  sessions: DisplaySession[]
  nextCursor?: string
}

export interface CodexHistoryView {
  itemsRevision?: string
  itemsUnchanged?: true
  permissionPreset?: string
  observedState: CodexObservedState
  hasExplicitObservation: boolean
  awaitingSync: false | 'pending' | 'active'
  running: boolean
  session: DisplaySession
  items: DisplayHistoryItem[]
}

export type CodexObservedState = 'active' | 'waitingApproval' | 'waitingInput' | 'idle' | 'unknown'

export function codexPermissionMode(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  if ('permissionPreset' in value) {
    const preset = value.permissionPreset
    return typeof preset === 'string' && ['read-only', 'workspace-write', 'auto-review', 'danger-full-access', 'custom'].includes(preset) ? preset : undefined
  }
  const settings = isRecord(value.threadSettings) ? value.threadSettings : value
  const sandbox = settings.sandboxPolicy ?? settings.sandbox
  const type = isRecord(sandbox) ? sandbox.type : sandbox
  const approval = settings.approvalPolicy
  if (typeof type !== 'string' || !type || !approval) return undefined
  if (type === 'readOnly' || type === 'read-only') return 'read-only'
  if ((type === 'workspaceWrite' || type === 'workspace-write') && approval === 'on-request') {
    return settings.approvalsReviewer === 'auto_review' || settings.approvalsReviewer === 'guardian_subagent' ? 'auto-review' : 'workspace-write'
  }
  if ((type === 'dangerFullAccess' || type === 'danger-full-access') && approval === 'never') return 'danger-full-access'
  return 'custom'
}

/** Works with legacy Hosts as well as a Host that compared the shared turn index. */
export function codexObservedState(result: unknown, fallback: CodexObservedState = 'unknown'): CodexObservedState {
  if (!isRecord(result)) return 'unknown'
  const reported = result.observedState
  // A Host can explicitly report unknown after checking an orphaned turn.
  // Its unfinished history is still readable, but cannot attest to a live run.
  if (reported === 'unknown' || reported === 'active' || reported === 'waitingApproval' || reported === 'waitingInput' || reported === 'idle') return reported
  const thread = isRecord(result.thread) ? result.thread : {}
  const status = isRecord(thread.status) ? thread.status : {}
  if (status.type === 'active') {
    const flags = Array.isArray(status.activeFlags) ? status.activeFlags : []
    return flags.includes('waitingOnApproval') ? 'waitingApproval' : flags.includes('waitingOnUserInput') ? 'waitingInput' : 'active'
  }
  if (status.type === 'idle' || status.type === 'systemError') return 'idle'
  const last = Array.isArray(thread.turns) ? thread.turns.at(-1) : undefined
  if (['completed', 'failed', 'interrupted'].includes(String(result.externalTurnStatus))) return 'idle'
  if (result.externalTurnStatus === 'inProgress') return 'active'
  if (status.type !== 'notLoaded' && (last?.status === 'inProgress' || last?.status === 'running')) return 'active'
  if (last?.status === 'completed'
    || last?.status === 'failed' || (last?.status === 'interrupted' && last.completedAt != null)) return 'idle'
  return fallback
}

export interface CodexPendingApproval {
  requestHandle: string
  kind: 'command' | 'file-change'
  command?: string
  reason?: string
}

export interface CodexTimelineState {
  session: DisplaySession
  items: DisplayHistoryItem[]
  activeTurnId?: string
  activeTurnStartedAt?: number
  approval?: CodexPendingApproval
}

export interface CodexStream {
  streamId: string
  close(): Promise<void>
}

const MAX_DISPLAY_ITEM_TEXT = 256 * 1024
const CODEX_CLOSE_TIMEOUT_MS = 5000
const CODEX_MODEL_PAGE_LIMIT = 100
const MAX_CODEX_MODEL_PAGES = 32
const CODEX_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const DATA_IMAGE_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/u
export const MAX_CODEX_CLIPBOARD_BYTES = 16 * 1024 * 1024

export function codexClipboardMediaType(name: string): string | undefined {
  const ext = /^codex-clipboard-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(png|jpe?g|gif|webp)$/i.exec(name)?.[1]?.toLowerCase()
  return ext && 'image/' + (ext === 'jpg' ? 'jpeg' : ext)
}

export function codexClipboardDataUrl(name: string, result: unknown): string | undefined {
  const mediaType = codexClipboardMediaType(name)
  if (!mediaType || !isRecord(result) || typeof result.data !== 'string'
    || result.data.length > Math.ceil(MAX_CODEX_CLIPBOARD_BYTES / 3) * 4
    || !isCanonicalBase64(result.data) || sniffImageMediaType(result.data) !== mediaType) return undefined
  // Older Hosts only served PNG and returned the bytes without a media type.
  if ((result.mediaType ?? 'image/png') !== mediaType) return undefined
  return 'data:' + mediaType + ';base64,' + result.data
}

// Opening a stream and committing a transfer allocate resources asynchronously
// on the Host. Keep the acknowledgement for cleanup even after the UI leaves.
function untilAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    void operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** Shared Web/Android client for the independent Codex domain in Remote. */
export class CodexRemoteClient {
  constructor(private readonly core: RemoteClientCore, private readonly historyPreview = false) {}

  /** Low-level allowlisted request used by the Desktop Web loopback facade. */
  private previewSupported = true
  async request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (method === 'dsh/sessionHistory' && this.historyPreview && this.previewSupported) {
      try {return await this.core.rpc('codex.app.call', {method, params, previewHistory: true}, signal)}
      catch (error) {
        const code = (error as {code?: string})?.code
        if (code !== 'INVALID_MESSAGE' && code !== 'RESPONSE_TOO_LARGE') throw error
        if (code === 'INVALID_MESSAGE') this.previewSupported = false
      }
    }
    const largeHistory = method === 'thread/resume' || method === 'dsh/sessionAttachment' || method === 'dsh/historyDetail' || method === 'dsh/sessionHistory'
      || method === 'thread/read' && isRecord(params) && params.includeTurns === true
    return this.call(method, params, largeHistory || hasImageInput(params), signal)
  }

  async account(signal?: AbortSignal): Promise<unknown> {
    return this.call('account/read', { refreshToken: false }, false, signal)
  }

  async models(signal?: AbortSignal): Promise<unknown> {
    const data: unknown[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    for (let page = 0; page < MAX_CODEX_MODEL_PAGES; page += 1) {
      const result = await this.call('model/list', {
        limit: CODEX_MODEL_PAGE_LIMIT,
        includeHidden: false,
        ...(cursor === undefined ? {} : { cursor }),
      }, false, signal)
      if (!isRecord(result) || !Array.isArray(result.data)) throw invalidResponse('model list')
      data.push(...result.data)
      const nextCursor = typeof result.nextCursor === 'string' && result.nextCursor.length > 0
        ? result.nextCursor
        : undefined
      if (nextCursor === undefined) return { ...result, data }
      if (cursors.has(nextCursor)) throw invalidResponse('model list pagination')
      cursors.add(nextCursor)
      cursor = nextCursor
    }
    throw invalidResponse('model list pagination')
  }

  async threads(params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<CodexThreadListPage> {
    const result = await this.call('thread/list', params, false, signal)
    if (!isRecord(result) || !Array.isArray(result.data)) throw invalidResponse('thread list')
    return {
      sessions: result.data.map(thread => projectCodexThread(thread)).filter((value): value is DisplaySession => value !== undefined),
      ...(typeof result.nextCursor === 'string' ? { nextCursor: result.nextCursor } : {}),
    }
  }

  async history(threadId: string, signal?: AbortSignal, includeTurns = true): Promise<CodexHistoryView> {
    const result = await this.call('thread/read', { threadId, includeTurns }, includeTurns, signal)
    return projectCodexHistoryView(result)
  }

  /** Only after this Host advertises v1 on the thread's metadata read. */
  async displayHistory(threadId: string, signal?: AbortSignal, ifItemsRevision?: string): Promise<CodexHistoryView> {
    const result = await this.call('dsh/threadDisplayHistory', {
      threadId, version: 1, ...(ifItemsRevision && { ifItemsRevision }),
    }, true, signal)
    if (!isRecord(result) || !isRecord(result.session) || result.session.id !== `codex:${threadId}` ||
        result.session.nativeId !== threadId || result.session.backend !== 'codex' ||
        typeof result.running !== 'boolean' || typeof result.hasExplicitObservation !== 'boolean' ||
        result.observedState !== codexObservedState(result) ||
        (result.awaitingSync !== false && result.awaitingSync !== 'pending' && result.awaitingSync !== 'active') ||
        !Array.isArray(result.items) || !result.items.every(item => isDisplayHistoryItem(item, threadId)) ||
        (result.itemsRevision !== undefined && (typeof result.itemsRevision !== 'string' ||
          !/^[a-f0-9]{64}$/.test(result.itemsRevision) || result.running || result.awaitingSync || result.observedState !== 'idle')) ||
        (result.itemsUnchanged !== undefined && (result.itemsUnchanged !== true || !ifItemsRevision ||
          result.itemsRevision !== ifItemsRevision || result.items.length !== 0))) {
      throw invalidResponse('display history')
    }
    // Explicit null clears a previous permission. An omitted key leaves it alone.
    if ('permissionPreset' in result) result.permissionPreset = codexPermissionMode(result)
    return result as unknown as CodexHistoryView
  }

  /** Request one bounded preview. Older Hosts may reject it without loading the full transcript. */
  async historyTail(threadId: string, maxTurns: number, signal?: AbortSignal, indexedOnly = false): Promise<CodexHistoryView & { hasMoreTurns: boolean }> {
    const result = await this.call('dsh/threadHistoryTail', { threadId, maxTurns, ...(indexedOnly && { indexedOnly: true }) }, false, signal)
    if (!isRecord(result) || !isRecord(result.session) || result.session.id !== `codex:${threadId}` ||
        !Array.isArray(result.items) || typeof result.hasMoreTurns !== 'boolean' ||
        !result.items.every(item => isRecord(item) && item.sessionId === `codex:${threadId}`)) {
      throw invalidResponse('thread history preview')
    }
    return result as unknown as CodexHistoryView & { hasMoreTurns: boolean }
  }

  async start(cwd: string, model?: string, signal?: AbortSignal): Promise<DisplaySession> {
    const result = await this.call('thread/start', { cwd, ...(model === undefined ? {} : { model }) }, false, signal)
    return requireProjectedThread(result)
  }

  async resume(threadId: string, signal?: AbortSignal): Promise<DisplaySession> {
    return requireProjectedThread(await this.call('thread/resume', { threadId }, false, signal))
  }

  async fork(threadId: string, lastTurnId?: string, signal?: AbortSignal): Promise<DisplaySession> {
    return requireProjectedThread(await this.call('thread/fork', {
      threadId,
      ...(lastTurnId === undefined ? {} : { lastTurnId }),
    }, true, signal))
  }

  async rename(threadId: string, name: string, signal?: AbortSignal): Promise<void> {
    await this.call('thread/name/set', { threadId, name }, false, signal)
  }

  async prompt(threadId: string, text: string, signal?: AbortSignal): Promise<unknown> {
    return this.call('turn/start', { threadId, input: [{ type: 'text', text }] }, false, signal)
  }

  async steer(threadId: string, expectedTurnId: string, text: string, signal?: AbortSignal): Promise<unknown> {
    return this.call('turn/steer', {
      threadId,
      expectedTurnId,
      input: [{ type: 'text', text }],
    }, false, signal)
  }

  async interrupt(threadId: string, turnId: string, signal?: AbortSignal): Promise<void> {
    await this.call('turn/interrupt', { threadId, turnId }, false, signal)
  }

  async respond(requestHandle: string, decision: 'accept' | 'decline' | 'cancel', signal?: AbortSignal): Promise<void> {
    await this.core.rpc('codex.app.respond', { requestHandle, decision }, signal)
  }

  async subscribe(
    threadId: string,
    onFrame: (frame: CodexAppFrameData['frame']) => void,
    signal?: AbortSignal,
    onClose?: (reason: CodexAppStreamClosedData['reason']) => void,
  ): Promise<CodexStream> {
    signal?.throwIfAborted()
    const streamId = createRemoteId()
    let closed = false
    let unsubscribe: () => void = () => undefined
    const markClosed = () => {
      if (closed) return false
      closed = true
      unsubscribe()
      return true
    }
    unsubscribe = this.core.onEvent(event => {
      if (!isRecord(event.data) || event.data.streamId !== streamId) return
      if (event.event === 'codex.app.stream.closed') {
        if (!markClosed()) return
        onClose?.(codexStreamCloseReason(event.data.reason))
        return
      }
      if (event.event !== 'codex.app.frame' || !isRecord(event.data.frame)
        || typeof event.data.frame.method !== 'string') return
      onFrame(event.data.frame as CodexAppFrameData['frame'])
    })
    const closeRemote = () => this.core.rpc('codex.app.stream.close', { streamId }, undefined, CODEX_CLOSE_TIMEOUT_MS).catch(() => undefined)
    const opened = this.core.rpc('codex.app.stream.open', { streamId, threadId })
    try {
      await untilAbort(opened, signal)
    } catch (error) {
      markClosed()
      if (signal?.aborted) void opened.then(closeRemote, closeRemote)
      throw error
    }
    return {
      streamId,
      close: async () => {
        if (!markClosed()) return
        await untilAbort(closeRemote(), signal).catch(() => undefined)
      },
    }
  }

  private async call(
    method: string,
    params: unknown,
    transfer: boolean,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const envelope = { method, params }
    if (!transfer) return this.core.rpc('codex.app.call', envelope, signal)
    return this.callTransferred(new TextEncoder().encode(JSON.stringify(envelope)), signal, method === 'dsh/threadDisplayHistory')
  }

  private async callTransferred(encoded: Uint8Array, signal: AbortSignal | undefined, cancelPendingRead: boolean): Promise<unknown> {
    signal?.throwIfAborted()
    if (encoded.byteLength === 0 || encoded.byteLength > MAX_CODEX_APP_TRANSFER_BYTES) {
      throw new RemoteGatewayError('INVALID_MESSAGE', 'The Codex request exceeds the transfer limit.')
    }
    const transferId = createCodexTransferId()
    const totalChunks = Math.ceil(encoded.byteLength / CODEX_APP_TRANSFER_CHUNK_BYTES)
    const opened = this.core.rpc('codex.app.transfer.open', { transferId, totalBytes: encoded.byteLength, totalChunks })
    let allocation: Promise<unknown> = opened
    let committingRead = false
    let needsClose = false
    try {
      await untilAbort(opened, signal)
      needsClose = true
      for (let index = 0; index < totalChunks; index += 1) {
        const start = index * CODEX_APP_TRANSFER_CHUNK_BYTES
        const chunk = encoded.subarray(start, Math.min(start + CODEX_APP_TRANSFER_CHUNK_BYTES, encoded.byteLength))
        await this.core.rpc('codex.app.transfer.chunk', { transferId, index, data: bytesToBase64(chunk) }, signal)
      }
      signal?.throwIfAborted()
      const commit = this.core.rpc<CodexAppTransferCommitResult>('codex.app.transfer.commit', { transferId })
      allocation = commit
      committingRead = cancelPendingRead
      const committed = await untilAbort(commit, signal)
      committingRead = false
      if (committed.kind === 'inline') return committed.response
      if (committed.transferId !== transferId
        || committed.totalBytes <= 0
        || committed.totalBytes > MAX_CODEX_APP_TRANSFER_BYTES
        || committed.totalChunks !== Math.ceil(committed.totalBytes / CODEX_APP_TRANSFER_CHUNK_BYTES)) {
        throw invalidResponse('transfer descriptor')
      }
      const response = new Uint8Array(committed.totalBytes)
      let offset = 0
      for (let index = 0; index < committed.totalChunks; index += 1) {
        const result = await this.core.rpc<CodexAppTransferReadResult>(
          'codex.app.transfer.read',
          { transferId, index },
          signal,
        )
        if (result.transferId !== transferId || result.index !== index) throw invalidResponse('transfer ordering')
        const expected = Math.min(CODEX_APP_TRANSFER_CHUNK_BYTES, committed.totalBytes - offset)
        decodeTransferChunk(result.data, response.subarray(offset, offset + expected))
        offset += expected
      }
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response)) as unknown
    } finally {
      const close = () => this.core.rpc('codex.app.transfer.close', { transferId }, undefined, CODEX_CLOSE_TIMEOUT_MS).catch(() => undefined)
      if (signal?.aborted && committingRead) {
        // The v1 Host can discard a pending read before serializing it. Keep
        // the late cleanup if close raced ahead of commit or its reply was lost.
        void close().then(result => {
          if (!isRecord(result) || result.closed !== true) void allocation.then(close, close)
        })
      } else if (signal?.aborted) void allocation.then(close, close)
      else if (needsClose) await untilAbort(close(), signal).catch(() => undefined)
    }
  }
}

// Full histories arrive across the same trust boundary as native items. Keep
// thread identity, inline image restrictions and clipboard filenames intact.
function isDisplayHistoryItem(item: unknown, threadId: string): boolean {
  return isRecord(item) && item.sessionId === `codex:${threadId}` && item.backend === 'codex' &&
    typeof item.id === 'string' && typeof item.kind === 'string' &&
    isRecord(item.nativeRef) && item.nativeRef.threadId === threadId && typeof item.nativeRef.turnId === 'string' &&
    (item.text === undefined || typeof item.text === 'string') &&
    (item.usageLimit === undefined || isDisplayUsageLimit(item.usageLimit)) &&
    (item.role === undefined || item.role === 'user' || item.role === 'assistant') &&
    (item.images === undefined || Array.isArray(item.images) && item.images.every(image =>
      isRecord(image) && typeof image.uri === 'string' && parseDataImageUrl(image.uri) !== undefined &&
      (image.name === undefined || typeof image.name === 'string'))) &&
    (item.clipboardFiles === undefined || Array.isArray(item.clipboardFiles) && item.clipboardFiles.every(name =>
      typeof name === 'string' && codexClipboardMediaType(name) !== undefined))
}

function isDisplayUsageLimit(limit: unknown): boolean {
  if (!isRecord(limit)) return false
  const { resetsAt, retryAtText } = limit
  if (resetsAt !== undefined && (typeof resetsAt !== 'number' || resetsAt <= 0 || !Number.isFinite(new Date(resetsAt).getTime()))) return false
  // Apply the same restricted date/time grammar as a native quota notice.
  return retryAtText === undefined || typeof retryAtText === 'string' &&
    codexUsageLimit({ code: 'usageLimitExceeded', message: 'Try again at ' + retryAtText })?.retryAtText === retryAtText
}

function hasImageInput(params: unknown): boolean {
  return isRecord(params) && Array.isArray(params.input)
    && params.input.some(value => isRecord(value) && value.type === 'image')
}

export function projectCodexThread(value: unknown, items?: DisplayHistoryItem[]): DisplaySession | undefined {
  if (!isRecord(value) || typeof value.id !== 'string') return undefined
  const createdAt = normalizeTimestamp(value.createdAt)
  const updatedAt = normalizeTimestamp(value.updatedAt) || createdAt
  const model = projectCodexModel(value)
  const preview = typeof value.preview === 'string' && value.preview.trim().length > 0
    ? value.preview : firstUserPreview(items ?? projectCodexHistory(value))
  return {
    id: `codex:${value.id}`,
    backend: 'codex',
    nativeId: value.id,
    ...(typeof value.sessionId === 'string' ? { sessionTreeId: value.sessionId } : {}),
    ...(typeof value.name === 'string' && value.name.length > 0 ? { title: value.name } : {}),
    ...(preview === undefined ? {} : { preview }),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(model.model === undefined ? {} : { model: model.model }),
    ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
    ...(model.serviceTier === undefined ? {} : { serviceTier: model.serviceTier }),
    createdAt,
    updatedAt,
    status: projectThreadStatus(value.status),
    ...(typeof value.archived === 'boolean' ? { archived: value.archived } : {}),
    ...(typeof value.isPinned === 'boolean' ? { pinned: value.isPinned } : {}),
  }
}

/**
 * Extract model metadata without assuming one App Server release's exact
 * Thread shape. Newer servers put it on the Thread, while older responses
 * expose it only on the most recent Turn.
 */
export function projectCodexModel(value: unknown): { model?: string; reasoningEffort?: string; serviceTier?: string | null } {
  if (!isRecord(value)) return {}
  const candidates: unknown[] = []
  if (Array.isArray(value.turns)) {
    for (let index = value.turns.length - 1; index >= 0; index -= 1) candidates.push(value.turns[index])
  }
  candidates.push(value)
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue
    const model = typeof candidate.model === 'string' && candidate.model.length > 0
      ? candidate.model
      : typeof candidate.modelId === 'string' && candidate.modelId.length > 0
        ? candidate.modelId
        : undefined
    if (model === undefined) continue
    const reasoningEffort = typeof candidate.reasoningEffort === 'string' && candidate.reasoningEffort.length > 0
      ? candidate.reasoningEffort
      : typeof candidate.effort === 'string' && candidate.effort.length > 0
        ? candidate.effort
        : undefined
    const tier = candidate.serviceTier === undefined ? value.serviceTier : candidate.serviceTier
    return { model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(typeof tier === 'string' || tier === null ? {serviceTier: tier === 'default' ? null : tier} : {}) }
  }
  return {}
}

/**
 * Builds a deterministic, bounded Workspace fallback from cwd values that the
 * App Server already exposed through thread/list. Callers should use this only
 * when project/list has no usable projects.
 */
export function deriveCodexCwdWorkspaces(values: unknown[]): CodexCwdWorkspace[] {
  const byPath = new Map<string, CodexCwdWorkspace>()
  const usedIds = new Set<string>()
  for (const value of values) {
    const session = projectCodexThread(value)
    if (session === undefined || session.cwd === undefined || session.cwd.length === 0) continue
    const path = session.cwd
    if (!isAbsoluteWorkspacePath(path)) continue
    const key = normalizeWorkspacePath(path)
    const existing = byPath.get(key)
    if (existing !== undefined) {
      existing.createdAt = earliestTimestamp(existing.createdAt, session.createdAt)
      existing.updatedAt = Math.max(existing.updatedAt, session.updatedAt)
      continue
    }
    const baseId = `cwd-${hashWorkspacePath(key)}`
    let id = baseId
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${baseId}-${suffix}`
    usedIds.add(id)
    byPath.set(key, {
      id,
      name: workspaceBasename(path),
      path,
      position: byPath.size,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    })
  }
  return [...byPath.values()]
}

export function projectCodexHistoryView(result: unknown): CodexHistoryView {
  if (!isRecord(result) || !isRecord(result.thread)) throw invalidResponse('thread history')
  const items = projectCodexHistory(result.thread)
  const session = projectCodexThread(result.thread, items)
  if (session === undefined) throw invalidResponse('thread history')
  const turns = result.thread.turns
  const latest = Array.isArray(turns) ? turns.at(-1) : undefined
  const observedState = codexObservedState(result)
  const external = isRecord(result.thread.status) && result.thread.status.type === 'notLoaded'
  const running = !external && (observedState === 'active' || observedState === 'waitingApproval' || observedState === 'waitingInput')
  // A different writer's unfinished turn is projected as interrupted by
  // thread/read when this App Server has not loaded the thread.
  const unfinished = isRecord(latest) && latest.completedAt == null && ['inProgress', 'running', 'interrupted'].includes(String(latest.status))
  const awaitingSync = external && observedState === 'active' ? 'active' : external && observedState === 'unknown' && unfinished ? 'pending' : false
  const permissionPreset = codexPermissionMode(result)
  return { session, running, awaitingSync, observedState, hasExplicitObservation: result.observedState === observedState,
    ...('permissionPreset' in result || permissionPreset ? { permissionPreset } : {}), items }
}

export function projectCodexHistory(thread: unknown): DisplayHistoryItem[] {
  if (!isRecord(thread) || typeof thread.id !== 'string' || !Array.isArray(thread.turns)) return []
  const output: DisplayHistoryItem[] = []
  for (const turn of thread.turns) {
    if (isRecord(turn)) output.push(...projectTurn(turn, thread.id))
  }
  return output
}

/** Creates a replaceable persisted baseline before live notifications are reduced. */
export function createCodexTimelineState(thread: unknown): CodexTimelineState | undefined {
  const items = projectCodexHistory(thread)
  const session = projectCodexThread(thread, items)
  if (session === undefined) return undefined
  const record = isRecord(thread) ? thread : {}
  const activeTurnId = findActiveTurnId(record.turns)
  const active = activeTurnId && Array.isArray(record.turns) ? record.turns.find(turn => turn?.id === activeTurnId) : undefined
  const start = normalizeTimestamp(active?.startedAt)
  return {
    session,
    items,
    ...(activeTurnId === undefined ? {} : { activeTurnId }),
    ...(start ? { activeTurnStartedAt: start } : {}),
  }
}

/**
 * Reduces official App Server notifications into the DSH display projection.
 * Persisted baselines replace this state after reconnect; mutations are never
 * replayed by the reducer.
 */
export function reduceCodexTimelineFrame(
  state: CodexTimelineState,
  frame: { method: string; params: unknown },
): CodexTimelineState {
  const next = reduceCodexFrame(state, frame)
  if (next.session.preview?.trim()) return next
  const preview = firstUserPreview(next.items)
  return preview === undefined ? next : { ...next, session: { ...next.session, preview } }
}

/** A live Thread has no preview until a later read; retain its first user message. */
function firstUserPreview(items: DisplayHistoryItem[]): string | undefined {
  for (const item of items) {
    if (item.kind !== 'message' || item.role !== 'user') continue
    const preview = item.text?.replace(/\s+/g, ' ').trim().slice(0, 160)
    if (preview) return preview
  }
  return undefined
}

function reduceCodexFrame(
  state: CodexTimelineState,
  frame: { method: string; params: unknown },
): CodexTimelineState {
  const params = isRecord(frame.params) ? frame.params : {}
  if (frame.method === 'thread/status/changed') {
    const status = projectThreadStatus(params.status)
    if (isRecord(params.status) && params.status.type === 'notLoaded') {
      // Losing live observation invalidates the turn handle without proving that
      // the last received tool call or assistant message completed.
      return { ...state, session: { ...state.session, status }, activeTurnId: undefined, activeTurnStartedAt: undefined, approval: undefined }
    }
    // An inactive/system-error status is terminal evidence for the current
    // turn even if the App Server omits or delays turn/completed. Clear the
    // turn handle so a later approval resolution cannot revive `running`.
    if (status === 'idle' || status === 'failed') {
      const terminalItemStatus = status === 'failed' ? 'failed' as const : 'completed' as const
      const next = {
        ...state,
        session: { ...state.session, status },
        // Some App Server failure paths report only thread/status/changed and
        // omit turn/completed. Settle transient rows so the UI cannot keep an
        // assistant spinner or running tool forever.
        items: state.items.map(item => item.status === 'running'
          ? { ...item, status: terminalItemStatus }
          : item),
      }
      delete next.activeTurnId
      delete next.activeTurnStartedAt
      return next
    }
    return { ...state, session: { ...state.session, status } }
  }
  if (frame.method === 'thread/name/updated' && typeof params.threadName === 'string') {
    return { ...state, session: { ...state.session, title: params.threadName } }
  }
  if (frame.method === 'thread/archived') return { ...state, session: { ...state.session, archived: true } }
  if (frame.method === 'thread/unarchived') return { ...state, session: { ...state.session, archived: false } }

  if (frame.method === 'turn/started') {
    const turn = isRecord(params.turn) ? params.turn : undefined
    const turnId = typeof turn?.id === 'string' ? turn.id : undefined
    const start = normalizeTimestamp(turn?.startedAt)
    return {
      ...state,
      items: turn === undefined ? state.items : upsertItems(state.items, projectTurn(turn, state.session.nativeId)),
      ...(turnId === undefined ? {} : { activeTurnId: turnId }),
      activeTurnStartedAt: start || undefined,
      session: { ...state.session, status: 'running' },
    }
  }

  if (frame.method === 'item/started' || frame.method === 'item/completed') {
    const item = params.item
    const turnId = extractNotificationTurnId(params)
    if (turnId === undefined) return state
    const projected = projectCodexItem(item, state.session.nativeId, turnId, state.session.id, state.items.length,
      frame.method === 'item/started' ? 'running' : 'completed')
    if (isRecord(item) && item.type === 'userMessage' && !state.items.some(row => row.nativeRef.turnId === turnId)) {
      projected.initialPrompt = true
    }
    if (turnId === state.activeTurnId && state.activeTurnStartedAt) projected.turnStartedAt = state.activeTurnStartedAt
    return {
      ...state,
      items: upsertItems(state.items, [projected]),
    }
  }

  if (frame.method === 'item/agentMessage/delta'
    && typeof params.itemId === 'string'
    && typeof params.delta === 'string') {
    const turnId = extractNotificationTurnId(params) ?? state.activeTurnId ?? 'active'
    const itemId = params.itemId
    const id = `codex:${state.session.nativeId}:${turnId}:${itemId}`
    const index = state.items.findIndex(item => item.id === id || item.nativeRef.itemId === itemId)
    if (index < 0) {
      return {
        ...state,
        items: [...state.items, {
          id,
          sessionId: state.session.id,
          backend: 'codex',
          kind: 'message',
          role: 'assistant',
          text: params.delta,
          ...(turnId === state.activeTurnId && state.activeTurnStartedAt ? { turnStartedAt: state.activeTurnStartedAt } : {}),
          status: 'running',
          nativeRef: { threadId: state.session.nativeId, turnId, itemId },
        }],
      }
    }
    const next = [...state.items]
    const current = next[index]!
    next[index] = { ...current, text: `${current.text ?? ''}${params.delta}`, status: 'running' }
    return { ...state, items: next }
  }

  if ((frame.method === 'item/reasoning/summaryTextDelta'
    || frame.method === 'item/reasoning/textDelta'
    || frame.method === 'item/plan/delta')
    && typeof params.itemId === 'string'
    && typeof params.delta === 'string') {
    const turnId = extractNotificationTurnId(params) ?? state.activeTurnId ?? 'active'
    const type = frame.method === 'item/plan/delta' ? 'plan' : 'reasoning'
    return appendOrCreateStatusItem(state, params.itemId, turnId, type, params.delta)
  }

  if (frame.method === 'turn/plan/updated' && Array.isArray(params.plan)) {
    const turnId = extractNotificationTurnId(params) ?? state.activeTurnId ?? 'active'
    const text = params.plan.flatMap(value => {
      const item = isRecord(value) ? value : undefined
      if (typeof item?.step !== 'string') return []
      const marker = item.status === 'completed' ? '[x]' : item.status === 'inProgress' ? '[~]' : '[ ]'
      return [`${marker} ${item.step}`]
    }).join('\n')
    // This is a snapshot of planned steps. It does not start a plan-writing activity.
    return replaceOrCreateStatusItem(state, `plan:${turnId}`, turnId, 'plan', text, 'completed')
  }

  if ((frame.method === 'item/commandExecution/outputDelta'
    || frame.method === 'item/fileChange/outputDelta')
    && typeof params.itemId === 'string'
    && typeof params.delta === 'string') {
    return appendItemText(state, params.itemId, params.delta)
  }

  if (frame.method === 'item/mcpToolCall/progress'
    && typeof params.itemId === 'string'
    && typeof params.message === 'string') {
    return appendItemText(state, params.itemId, `\n${params.message}`)
  }

  if (frame.method === 'item/fileChange/patchUpdated'
    && typeof params.itemId === 'string'
    && Array.isArray(params.changes)) {
    return replaceItemText(state, params.itemId, fileChangeText(params.changes))
  }

  if (frame.method === 'serverRequest/resolved' && state.approval !== undefined) {
    const requestHandle = state.approval.requestHandle
    return {
      ...state,
      approval: undefined,
      items: state.items.map(item => item.nativeRef.requestHandle === requestHandle
        ? { ...item, status: 'completed' as const }
        : item),
      session: { ...state.session, status: state.activeTurnId === undefined ? 'idle' : 'running' },
    }
  }

  if (frame.method === 'error' && params.willRetry === false) {
    const limit = codexUsageLimit(params.error)
    const turnId = extractNotificationTurnId(params)
    if (!limit || !turnId) return state
    const items = upsertItems(state.items, [quotaItem(state.session.nativeId, turnId, limit)])
    if (state.activeTurnId && state.activeTurnId !== turnId) return { ...state, items }
    return { ...state, activeTurnId: undefined, activeTurnStartedAt: undefined, approval: undefined,
      items: items.map(item => item.nativeRef.turnId === turnId && item.status === 'running' ? { ...item, status: 'failed' } : item),
      session: { ...state.session, status: 'failed' } }
  }

  if (frame.method === 'turn/completed') {
    const turn = isRecord(params.turn) ? params.turn : undefined
    const failed = turn?.status === 'failed' || turn?.error !== null && turn?.error !== undefined
    let items = state.items
    if (turn && typeof turn.id === 'string') {
      items = upsertItems(items, projectTurn(turn, state.session.nativeId))
      items = items.map(item => item.nativeRef.turnId === turn.id && item.status === 'running'
        ? { ...item, status: failed ? 'failed' : 'completed' } : item)
      // Some completion notifications omit the items already delivered as live events.
      const timing = projectTurnTiming(turn)
      if (timing.turnStartedAt === undefined && state.activeTurnId === turn.id && state.activeTurnStartedAt) timing.turnStartedAt = state.activeTurnStartedAt
      if (Object.keys(timing).length) items = items.map(item =>
        item.nativeRef.turnId === turn.id ? { ...item, ...timing } : item)
      if (state.activeTurnId && state.activeTurnId !== turn.id) return { ...state, items }
    }
    const next = {
      ...state,
      session: { ...state.session, status: failed ? 'failed' as const : 'idle' as const },
      items,
      approval: undefined,
    }
    delete next.activeTurnId
    delete next.activeTurnStartedAt
    return next
  }

  if ((frame.method === 'item/commandExecution/requestApproval'
    || frame.method === 'item/fileChange/requestApproval')
    && typeof params.requestHandle === 'string') {
    const command = commandText(params.command)
    const approval: CodexPendingApproval = {
      requestHandle: params.requestHandle,
      kind: frame.method === 'item/commandExecution/requestApproval' ? 'command' : 'file-change',
      ...(command === undefined ? {} : { command }),
      ...(typeof params.reason === 'string' ? { reason: params.reason } : {}),
    }
    const turnId = extractNotificationTurnId(params)
    const approvalItem: DisplayHistoryItem = {
      id: `codex:${state.session.nativeId}:${turnId ?? 'approval'}:${params.requestHandle}`,
      sessionId: state.session.id,
      backend: 'codex',
      kind: 'approval',
      text: command ?? (approval.kind === 'file-change' ? 'File change approval' : 'Command approval'),
      status: 'running',
      nativeRef: {
        threadId: state.session.nativeId,
        ...(turnId === undefined ? {} : { turnId }),
        requestHandle: params.requestHandle,
      },
      details: {
        kind: approval.kind,
        ...(approval.reason === undefined ? {} : { reason: approval.reason }),
      },
    }
    return { ...state, approval, items: upsertItems(state.items, [approvalItem]), session: { ...state.session, status: 'waiting' } }
  }
  return state
}

export function projectCodexItem(
  value: unknown,
  threadId: string,
  turnId: string,
  sessionId: string,
  index: number,
  phase?: 'running' | 'completed',
): DisplayHistoryItem {
  const item = isRecord(value) ? value : {}
  const itemId = typeof item.id === 'string' ? item.id : `${turnId}:${index}`
  const type = typeof item.type === 'string' ? item.type : 'unknown'
  const status = projectItemStatus(item.status, phase)
  const base = {
    id: `codex:${threadId}:${turnId}:${itemId}`,
    sessionId,
    backend: 'codex' as const,
    nativeRef: { threadId, turnId, ...(typeof item.id === 'string' ? { itemId: item.id } : {}) },
    ...(normalizeTimestamp(item.createdAt) > 0 ? { createdAt: normalizeTimestamp(item.createdAt) } : {}),
  }
  if (type === 'userMessage' || isAcceptedCodexSteer(item)) {
    const content = type === 'userMessage' ? item.content : item.input
    const images = itemImages(item)
    const clipboardFiles = Array.isArray(content) ? content.flatMap(block => {
      if (!isRecord(block) || block.type !== 'localImage' || typeof block.path !== 'string') return []
      const name = block.path.split(/[\\/]/).pop() ?? ''
      return codexClipboardMediaType(name) ? [name] : []
    }) : []
    return {
      ...(clipboardFiles.length ? { clipboardFiles } : {}),
      ...base,
      kind: 'message',
      role: 'user',
      text: itemText(item),
      ...(images.length === 0 ? {} : { images }),
    }
  }
  if (type === 'agentMessage') {
    const images = itemImages(item)
    return {
      ...base,
      kind: 'message',
      role: 'assistant',
      ...(item.phase === 'commentary' || item.phase === 'final_answer' ? { assistantPhase: item.phase } : {}),
      text: itemText(item),
      ...(Array.isArray(item.questions) && item.questions.length ? { questions: item.questions } : {}),
      ...(typeof item.delivery === 'string' ? { delivery: item.delivery } : {}),
      ...(images.length === 0 ? {} : { images }),
      status,
    }
  }
  if (type === 'commandExecution') {
    return { ...base, kind: 'tool', text: commandExecutionText(item), status, details: { type } }
  }
  if (isToolItemType(type)) {
    const images = toolItemImages(item)
    return {
      ...base,
      kind: 'tool',
      text: toolCallText(item, status === 'running'),
      ...(images.length === 0 ? {} : { images }),
      status,
      details: { type },
    }
  }
  if (type === 'fileChange') {
    return { ...base, kind: 'file-change', text: fileChangeText(item.changes), status, details: { type } }
  }
  if (type === 'plan' || type === 'reasoning') {
    return { ...base, kind: 'status', text: itemText(item) ?? textArray(item.summary) ?? '', status, details: { type } }
  }
  if (type === 'error') return { ...base, kind: 'error', text: itemText(item), status: 'failed', details: { type } }
  return { ...base, kind: 'unknown', text: `Unsupported Codex item: ${type}`, details: { type } }
}

function projectTurnTiming(turn: Record<string, unknown>) {
  const start = normalizeTimestamp(turn.startedAt)
  const end = normalizeTimestamp(turn.completedAt)
  const duration = turn.durationMs
  return {
    ...(start > 0 ? { turnStartedAt: start } : {}),
    ...(end > 0 ? { turnCompletedAt: end } : {}),
    ...(typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? { turnDurationMs: duration } : {}),
  }
}

function projectTurn(turn: Record<string, unknown>, threadId: string): DisplayHistoryItem[] {
  if (typeof turn.id !== 'string') return []
  const sessionId = `codex:${threadId}`
  const timing = projectTurnTiming(turn)
  const terminal = turn.status === 'completed' || turn.status === 'failed' || timing.turnCompletedAt !== undefined
  const items: DisplayHistoryItem[] = (Array.isArray(turn.items) ? turn.items : []).map((item, index) => ({
    ...projectCodexItem(item, threadId, turn.id as string, sessionId, index, terminal ? 'completed' : undefined), ...timing,
  }))
  if (items[0] && Array.isArray(turn.items) && turn.items[0]?.type === 'userMessage') items[0].initialPrompt = true
  const limit = codexUsageLimit(turn.error)
  if (limit) items.push({ ...quotaItem(threadId, turn.id, limit), ...timing })
  return items
}

function upsertItems(current: DisplayHistoryItem[], incoming: DisplayHistoryItem[]): DisplayHistoryItem[] {
  if (incoming.length === 0) return current
  const next = [...current]
  for (const item of incoming) {
    const index = next.findIndex(value => value.id === item.id)
    if (index < 0) {
      // A partial completion notification may only include a later input.
      if (item.initialPrompt && next.some(row => row.nativeRef.turnId === item.nativeRef.turnId)) delete item.initialPrompt
      next.push(item)
    } else {
      const previous = next[index]!
      if (item.role === 'user' && previous.role === 'user') {
        // item/completed may omit timestamps already supplied by item/started.
        if (previous.createdAt !== undefined) item.createdAt ??= previous.createdAt
        if (previous.initialPrompt) {
          item.initialPrompt = true
          if (previous.turnStartedAt !== undefined) item.turnStartedAt ??= previous.turnStartedAt
        } else delete item.initialPrompt
      }
      next[index] = item
    }
  }
  return next
}

function appendItemText(state: CodexTimelineState, itemId: string, delta: string): CodexTimelineState {
  const index = state.items.findIndex(item => item.nativeRef.itemId === itemId)
  return index < 0 ? state : appendDisplayDelta(state, index, delta)
}

function appendDisplayDelta(state: CodexTimelineState, index: number, delta: string): CodexTimelineState {
  const current = state.items[index]!
  const prefix = current.text ?? ''
  // Once clipped, further appends cannot change this display row. Let the
  // completion or replacement frame supply the final text and status.
  if (current.status === 'running' && prefix.length === MAX_DISPLAY_ITEM_TEXT + 2 && prefix.endsWith('\n…')) return state
  const text = prefix.length + delta.length <= MAX_DISPLAY_ITEM_TEXT ? prefix + delta : boundedText(prefix, delta)
  const items = [...state.items]
  items[index] = { ...current, text, status: 'running' }
  return { ...state, items }
}

function replaceItemText(state: CodexTimelineState, itemId: string, text: string): CodexTimelineState {
  const index = state.items.findIndex(item => item.nativeRef.itemId === itemId)
  if (index < 0) return state
  const items = [...state.items]
  items[index] = { ...items[index]!, text: boundedText(text), status: 'running' }
  return { ...state, items }
}

function appendOrCreateStatusItem(
  state: CodexTimelineState,
  itemId: string,
  turnId: string,
  type: 'reasoning' | 'plan',
  delta: string,
): CodexTimelineState {
  const index = state.items.findIndex(item => item.nativeRef.itemId === itemId && item.details?.type === type)
  if (index < 0) return replaceOrCreateStatusItem(state, itemId, turnId, type, delta)
  return appendDisplayDelta(state, index, delta)
}

function replaceOrCreateStatusItem(
  state: CodexTimelineState,
  itemId: string,
  turnId: string,
  type: 'reasoning' | 'plan',
  text: string,
  status: 'running' | 'completed' = 'running',
): CodexTimelineState {
  const id = `codex:${state.session.nativeId}:${turnId}:${itemId}`
  const incoming: DisplayHistoryItem = {
    id,
    sessionId: state.session.id,
    backend: 'codex',
    kind: 'status',
    text: boundedText(text),
    status,
    nativeRef: { threadId: state.session.nativeId, turnId, itemId },
    details: { type },
  }
  const index = state.items.findIndex(item => item.id === id || item.nativeRef.itemId === itemId)
  if (index < 0) return { ...state, items: [...state.items, incoming] }
  const items = [...state.items]
  items[index] = incoming
  return { ...state, items }
}

function findActiveTurnId(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  for (let index = value.length - 1; index >= 0; index -= 1) {
    const turn = isRecord(value[index]) ? value[index] : undefined
    if (typeof turn?.id === 'string' && (turn.status === 'inProgress' || turn.status === 'running')) return turn.id
  }
  return undefined
}

function extractNotificationTurnId(params: Record<string, unknown>): string | undefined {
  if (typeof params.turnId === 'string') return params.turnId
  if (isRecord(params.turn) && typeof params.turn.id === 'string') return params.turn.id
  return undefined
}

function commandText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every(part => typeof part === 'string')) return value.join(' ')
  return undefined
}

function requireProjectedThread(result: unknown): DisplaySession {
  if (!isRecord(result)) throw invalidResponse('thread')
  const session = projectCodexThread(result.thread)
  if (session === undefined) throw invalidResponse('thread')
  // thread/start can report the selected model on the response before the
  // thread has a first turn or even a persisted history file.
  return { ...session, ...projectCodexModel(result) }
}

function projectThreadStatus(value: unknown): DisplaySession['status'] {
  if (!isRecord(value) || typeof value.type !== 'string') return 'idle'
  if (value.type === 'systemError') return 'failed'
  if (value.type !== 'active') return 'idle'
  return Array.isArray(value.activeFlags) && value.activeFlags.includes('waitingOnApproval') ? 'waiting' : 'running'
}

function projectItemStatus(value: unknown, phase?: 'running' | 'completed'): NonNullable<DisplayHistoryItem['status']> {
  if (value === 'failed') return 'failed'
  if (value === 'declined') return 'declined'
  // Several ThreadItem variants (including contextCompaction) carry no status.
  // Live notifications carry the lifecycle in the method, history may only have the item.
  return phase ?? (value === 'inProgress' || value === 'running' ? 'running' : 'completed')
}

function itemText(item: Record<string, unknown>): string | undefined {
  if (typeof item.text === 'string') return boundedText(item.text)
  if (typeof item.content === 'string') return boundedText(item.content)
  const content = Array.isArray(item.content)
    ? item.content
    : Array.isArray(item.input) ? item.input : undefined
  if (content === undefined) return undefined
  const parts: string[] = []
  let length = 0
  for (const value of content) {
    const text = typeof value === 'string' ? value : isRecord(value)
      ? (typeof value.text === 'string' ? value.text : value.content) : undefined
    if (typeof text !== 'string') continue
    length += (parts.length ? 1 : 0) + text.length
    parts.push(text)
    if (length > MAX_DISPLAY_ITEM_TEXT) break
  }
  return parts.length > 0 ? boundedJoin(parts, '\n') : undefined
}

function itemImages(item: Record<string, unknown>): DisplayImage[] {
  const content = Array.isArray(item.content)
    ? item.content
    : Array.isArray(item.input) ? item.input : []
  return content.flatMap(value => {
    if (!isRecord(value) || !isImageContent(value)) return []
    const uri = imageDataUri(value)
    if (uri === undefined) return []
    return [{
      uri,
      ...(typeof value.name === 'string' && value.name.length > 0 ? { name: value.name } : {}),
    }]
  })
}

function toolItemImages(item: Record<string, unknown>): DisplayImage[] {
  const candidates = [
    isRecord(item.result) ? item.result : undefined,
    isRecord(item.output) ? item.output : undefined,
    Array.isArray(item.contentItems) ? { content: item.contentItems } : undefined,
    Array.isArray(item.output) ? { content: item.output } : undefined,
  ]
  for (const candidate of candidates) {
    if (candidate === undefined || !Array.isArray(candidate.content)) continue
    const images = itemImages(candidate)
    if (images.length > 0) return images
  }
  return []
}

function isImageContent(value: Record<string, unknown>): boolean {
  return value.type === 'image' || value.type === 'input_image'
}

function imageDataUri(value: Record<string, unknown>): string | undefined {
  const url = typeof value.url === 'string'
    ? value.url
    : typeof value.image_url === 'string'
      ? value.image_url
      : isRecord(value.image_url) && typeof value.image_url.url === 'string'
        ? value.image_url.url
        : undefined
  const parsed = url === undefined ? undefined : parseDataImageUrl(url)
  if (parsed !== undefined) return parsed.url

  if (typeof value.data !== 'string' || !isCanonicalBase64(value.data)) return undefined
  const mediaType = typeof value.mediaType === 'string'
    ? value.mediaType
    : typeof value.mimeType === 'string' ? value.mimeType : sniffImageMediaType(value.data)
  return mediaType !== undefined && CODEX_IMAGE_MEDIA_TYPES.has(mediaType)
    ? `data:${mediaType};base64,${value.data}`
    : undefined
}

function parseDataImageUrl(value: string): { url: string; mediaType: string; data: string } | undefined {
  const match = DATA_IMAGE_URL.exec(value)
  if (match === null) return undefined
  const mediaType = match[1]!
  const data = match[2]!
  if (!CODEX_IMAGE_MEDIA_TYPES.has(mediaType) || !isCanonicalBase64(data)) return undefined
  return { url: `data:${mediaType};base64,${data}`, mediaType, data }
}

function isCanonicalBase64(value: string): boolean {
  return value.length >= 4 && value.length % 4 === 0
    && /^[A-Za-z0-9+/]+={0,2}$/u.test(value)
}

function sniffImageMediaType(data: string): string | undefined {
  return codexImageMediaType(base64PrefixBytes(data, 32))
}

export function codexImageMediaType(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6
    && bytes[0] === 0x47
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39)
    && bytes[5] === 0x61) return 'image/gif'
  if (bytes.length >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50) return 'image/webp'
  return undefined
}

function base64PrefixBytes(value: string, maxBytes: number): Uint8Array {
  const chars = value.slice(0, Math.ceil(maxBytes / 3) * 4)
  let binary: string
  try {
    binary = atob(chars)
  } catch {
    return new Uint8Array()
  }
  const bytes = new Uint8Array(Math.min(binary.length, maxBytes))
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function isToolItemType(type: string): boolean {
  return type === 'mcpToolCall'
    || type === 'dynamicToolCall'
    || type === 'functionCallOutput'
    || type === 'hookPrompt'
    || type === 'collabAgentToolCall'
    || type === 'subAgentActivity'
    || type === 'webSearch'
    || type === 'imageView'
    || type === 'imageGeneration'
    || type === 'sleep'
    || type === 'enteredReviewMode'
    || type === 'exitedReviewMode'
    || type === 'contextCompaction'
}

function toolLabel(item: Record<string, unknown>): string | undefined {
  if (typeof item.tool === 'string') return item.tool
  if (typeof item.server === 'string' && typeof item.name === 'string') return `${item.server}: ${item.name}`
  if (typeof item.command === 'string') return item.command
  if (Array.isArray(item.command) && item.command.every(value => typeof value === 'string')) return boundedJoin(item.command, ' ')
  return typeof item.type === 'string' ? item.type : undefined
}

function commandExecutionText(item: Record<string, unknown>): string | undefined {
  const command = toolLabel(item)
  const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : undefined
  if (command === undefined) return output === undefined ? undefined : boundedText(output)
  return output ? boundedText(command, '\n\n', output) : boundedText(command)
}

function toolCallText(item: Record<string, unknown>, running: boolean): string | undefined {
  const type = typeof item.type === 'string' ? item.type : undefined
  if (type === 'webSearch') {
    if (running) return 'Web search'
    const count = Array.isArray(item.results) ? item.results.length : 0
    return count === 0 ? 'Web search completed.' : `Web search returned ${count} result${count === 1 ? '' : 's'}.`
  }
  if (type === 'imageView') return `${running ? 'View' : 'Viewed'} image: ${typeof item.path === 'string' ? item.path : 'image'}`
  if (type === 'imageGeneration') {
    if (running) return 'Image generation'
    return typeof item.savedPath === 'string'
      ? `Generated image: ${item.savedPath}`
      : `Image generation ${typeof item.status === 'string' ? item.status : 'completed'}.`
  }
  if (type === 'contextCompaction') return 'Context compaction'
  if (type === 'enteredReviewMode' || type === 'exitedReviewMode') {
    const action = type === 'enteredReviewMode' ? 'Entered' : 'Exited'
    return `${action} review mode${typeof item.review === 'string' ? `: ${item.review}` : '.'}`
  }
  if (type === 'sleep') return running ? 'Wait' : `Waited ${typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) ? item.durationMs : 0} ms.`
  if (type === 'subAgentActivity') {
    const kind = isRecord(item.kind) && typeof item.kind.type === 'string'
      ? item.kind.type
      : typeof item.kind === 'string' ? item.kind : 'Subagent activity'
    return [kind, typeof item.agentPath === 'string' ? item.agentPath : undefined]
      .filter((value): value is string => value !== undefined).join(': ')
  }
  const label = toolLabel(item)
  const error = compactUnknown(item.error)
  const rawResult = item.result ?? item.contentItems
  const result = itemText(isRecord(rawResult) ? rawResult : {})
    ?? (toolItemImages(item).length > 0 ? undefined : compactUnknown(rawResult))
  return boundedJoin([label, error, result].filter((value): value is string => value !== undefined && value !== ''), '\n\n') || undefined
}

function fileChangeText(value: unknown): string {
  if (!Array.isArray(value)) return 'File changes'
  const changes = value.flatMap(change => {
    if (!isRecord(change) || typeof change.path !== 'string') return []
    const kind = typeof change.kind === 'string' ? change.kind : 'update'
    return [`[${kind}] ${change.path}`]
  })
  return changes.length === 0 ? 'File changes' : boundedJoin(changes, '\n')
}

function textArray(value: unknown): string | undefined {
  return Array.isArray(value) && value.every(part => typeof part === 'string')
    ? boundedJoin(value, '\n')
    : undefined
}

function compactUnknown(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return boundedText(value)
  try {
    return boundedText(JSON.stringify(value, undefined, 2))
  } catch {
    return undefined
  }
}

function boundedJoin(parts: string[], separator: string): string {
  let length = 0
  for (let index = 0; index < parts.length; index++) {
    const before = index ? separator : ''
    length += before.length + parts[index]!.length
    if (length > MAX_DISPLAY_ITEM_TEXT) {
      return boundedText(parts.slice(0, index).join(separator), before, parts[index]!)
    }
  }
  return parts.join(separator)
}

function boundedText(...parts: string[]): string {
  // Clip before joining. Joining the visible fragments also copies a sliced
  // prefix out of a potentially huge string retained by the history view.
  let remaining = MAX_DISPLAY_ITEM_TEXT
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (part.length > remaining) {
      parts.length = i
      parts.push(part.slice(0, remaining), '\n…')
      break
    }
    remaining -= part.length
  }
  return parts.length === 1 ? parts[0]! : parts.join('')
}

export function isAcceptedCodexSteer(item: Record<string, unknown>): boolean {
  return item.type === 'steeringUserMessage' && (item.status === 'accepted' || item.steerAcknowledged === true)
}

/** Project native question titles and options as plain, read-only Markdown list items. */
export function codexAgentMessageText(text: string, questions: unknown): string {
  if (!Array.isArray(questions) || !questions.length) return text
  const lines = new Set(text.split(/\r?\n/).map(line => line.trim().replace(/^(?:[-*+] |\d+[.)] )/, '').trim()))
  const sections: string[] = []
  // Escape Markdown punctuation so a choice cannot turn into a link, image or checkbox.
  const literal = (value: string) => value.replace(/[!-/:-@[-`{-~]/g, '\\$&')
  for (const question of questions) {
    if (!isRecord(question) || typeof question.title !== 'string' || !question.title.trim()) continue
    const title = question.title.trim()
    const rows = lines.has(title) ? [] : [literal(title)]
    if (Array.isArray(question.options)) {
      for (const option of question.options) {
        if (typeof option === 'string' && option.trim() && !lines.has(option.trim())) rows.push('- ' + literal(option.trim()))
      }
    }
    if (rows.length) sections.push(rows.join('\n'))
  }
  return sections.length ? boundedText([text, ...sections].filter(Boolean).join('\n\n')) : text
}

function normalizeWorkspacePath(value: string): string {
  return value.replace(/[\\/]+$/u, '') || value
}

function isAbsoluteWorkspacePath(value: string): boolean {
  return value.startsWith('/')
    || /^\\\\[^\\]+\\[^\\]+/u.test(value)
    || /^[A-Za-z]:[\\/]/u.test(value)
}

function workspaceBasename(value: string): string {
  const normalized = normalizeWorkspacePath(value)
  return normalized.split(/[\\/]/u).at(-1) || value
}

function earliestTimestamp(left: number, right: number): number {
  if (left <= 0) return right
  if (right <= 0) return left
  return Math.min(left, right)
}

function hashWorkspacePath(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function normalizeTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return value < 10_000_000_000 ? value * 1_000 : value
}

function bytesToBase64(value: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < value.length; index += 1) binary += String.fromCharCode(value[index]!)
  return btoa(binary)
}

function decodeTransferChunk(value: string, target: Uint8Array): void {
  if (typeof value !== 'string' || value.length !== Math.ceil(target.length / 3) * 4) throw invalidResponse('transfer chunk')
  let binary: string
  try {
    binary = atob(value)
  } catch {
    throw invalidResponse('transfer data')
  }
  // Check the canonical spelling directly, without rebuilding the binary
  // string one character at a time or allocating another chunk of bytes.
  if (binary.length !== target.length || btoa(binary) !== value) throw invalidResponse('transfer data')
  for (let index = 0; index < binary.length; index += 1) target[index] = binary.charCodeAt(index)
}

function invalidResponse(part: string): RemoteGatewayError {
  return new RemoteGatewayError('INVALID_MESSAGE', `The Host returned an invalid Codex ${part}.`)
}

function codexStreamCloseReason(value: unknown): CodexAppStreamClosedData['reason'] {
  return value === 'cancelled'
    || value === 'completed'
    || value === 'failed'
    || value === 'peer-disconnected'
    ? value
    : 'failed'
}

function createCodexTransferId(): string {
  if (globalThis.crypto?.randomUUID !== undefined) return globalThis.crypto.randomUUID()
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues !== undefined) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
