/**
 * Unified agent backends (native Harness + Codex App Server + Agent ACP).
 *
 * The Host advertises optional surfaces through `harness.transport.describe`:
 * a per-backend capability (`codex.appserver.v1`, `agent.acp.claude.v1`, ...)
 * plus an optional `workspaceTypes` readiness table. This module turns that
 * description into availability, maps the Codex/ACP catalogs onto our
 * `WorkspaceInfo`/`SessionInfo`, and routes history reads by session-id prefix
 * (`codex:`, `claude:`, `cursor:`, ...).
 *
 * Everything except the thin RPC plumbing lives here so it can be unit-tested
 * with recorded Host shapes.
 */
import {
  deriveCodexCwdWorkspaces,
  projectCodexThread,
  type DisplayHistoryItem,
  type DisplaySession,
} from '@dsh-remote/client-core'
import type { HarnessHistoryEntry } from '@dsh-remote/client-core'
import { usageLimitMessage } from './codex-usage-limit.js'
import { hostExtension } from './host-runtime-capabilities.js'
import { codexAssistantContent } from './codex-question-reply.js'
import { foldHistory } from './fold-history.js'
import { messageContentText } from './message-fields.js'
import type {
  AgentBackend,
  AgentBackendStatus,
  ChatMessage,
  CreateSessionOptions,
  ModelSelection,
  SessionInfo,
  WorkspaceInfo,
} from './types.js'

/** Every backend the unified entry can show. */
export const AGENT_BACKENDS: readonly AgentBackend[] = [
  'harness',
  'codex',
  'cursor',
  'claude',
  'opencode',
  'pi',
  'antigravity',
  'hermes',
]

/** ACP backend ids (everything except the native Harness and Codex domains). */
export type AcpAgentBackend = Exclude<AgentBackend, 'harness' | 'codex'>

/** ACP backends in display order. */
export const ACP_AGENT_BACKENDS: readonly AcpAgentBackend[] = [
  'cursor',
  'claude',
  'opencode',
  'pi',
  'antigravity',
  'hermes',
]

const BACKEND_CAPABILITIES: Record<Exclude<AgentBackend, 'harness'>, string> = {
  codex: 'codex.appserver.v1',
  cursor: 'agent.acp.cursor.v1',
  claude: 'agent.acp.claude.v1',
  opencode: 'agent.acp.opencode.v1',
  pi: 'agent.acp.pi.v1',
  antigravity: 'agent.acp.antigravity.v1',
  hermes: 'agent.acp.hermes.v1',
}

export { sessionBackendFromId, splitAgentSessionId } from './session-id.js'

/** Workspace-type readiness entry as advertised by the Host. */
export interface WorkspaceTypeDescription {
  id: string
  capability: string
  available: boolean
}

/** Subset of `RemoteHostFeatures` needed for backend discovery. */
export interface HostBackendFeatures {
  remoteGateway?: boolean
  capabilities: readonly string[]
  workspaceTypes?: readonly WorkspaceTypeDescription[]
}

/** Mirrors `remoteWorkspaceTypeAvailable` from client-core (legacy Hosts omit types). */
export function workspaceTypeAvailable(
  capabilities: readonly string[],
  workspaceTypes: readonly WorkspaceTypeDescription[] | undefined,
  id: string,
  capability: string,
): boolean {
  if (!capabilities.includes(capability)) return false
  if (workspaceTypes === undefined) return true
  const entries = workspaceTypes.filter(item => item.id === id)
  return entries.length === 1 && entries[0]?.capability === capability && entries[0].available === true
}

/** A connected Host can have no enabled or ready backends. */
export function agentBackendsFromFeatures(features: HostBackendFeatures): AgentBackendStatus[] {
  const declared = features.capabilities.includes(hostExtension.declaration)
  const statuses: AgentBackendStatus[] = [{
    backend: 'harness',
    available: features.remoteGateway !== false,
    ...(declared && features.remoteGateway !== undefined && { enabled: features.remoteGateway }),
    ...(features.remoteGateway === false ? { reason: 'The Host does not expose the Typert Remote gateway.' } : {}),
  }]
  for (const backend of AGENT_BACKENDS) {
    if (backend === 'harness') continue
    const capability = BACKEND_CAPABILITIES[backend]
    const available = workspaceTypeAvailable(features.capabilities, features.workspaceTypes, backend, capability)
    // XW advertises the Codex extensions while enabled, even before App Server is ready.
    const enabled = features.capabilities.includes(capability) || (backend === 'codex' &&
      (features.capabilities.includes(hostExtension.codexQuota) || features.capabilities.includes(hostExtension.codexSubmit)))
    statuses.push({
      backend,
      available,
      ...(declared && backend === 'codex' && { enabled }),
      ...(available ? {} : {
        reason: enabled
          ? 'Enabled on the Host but not ready yet.'
          : 'Not enabled on the Host.',
      }),
    })
  }
  return statuses
}

export function resolveCreateBackend({ backend, workspaceId }: CreateSessionOptions): NonNullable<CreateSessionOptions['backend']> {
  if (backend) return backend
  if (workspaceId?.startsWith('claude:')) return 'claude'
  if (workspaceId?.startsWith('codex:')) return 'codex'
  return 'harness'
}

/** Workspace id for a backend-owned directory (`claude:cwd:...`). */
export function agentCwdWorkspaceId(backend: AcpAgentBackend | 'harness', path: string): string {
  return `${backend}:cwd:${encodeURIComponent(path)}`
}

/** Path of a backend-owned cwd workspace id, or undefined for other ids. */
export function agentCwdWorkspacePath(workspaceId: string): { backend: AgentBackend; path: string } | undefined {
  const match = /^(harness|cursor|claude|opencode|pi|antigravity|hermes):cwd:(.+)$/u.exec(workspaceId)
  if (match === null) return undefined
  try {
    return { backend: match[1] as AgentBackend, path: decodeURIComponent(match[2]!) }
  } catch {
    return undefined
  }
}

interface CodexProject {
  id: string
  name: string
  roots: string[]
  position: number
  updatedAt: number
  createdAt: number
}

/**
 * Map Codex `thread/list` + `project/list` onto our Workspace/Session shapes.
 * `projects` may be empty: fall back to cwd-derived readonly workspaces.
 */
export function codexCatalog(
  threads: readonly Record<string, unknown>[],
  projects: readonly Record<string, unknown>[],
): { workspaces: WorkspaceInfo[]; sessions: SessionInfo[] } {
  const parsedProjects = projects.flatMap((value, index) => {
    const project = parseCodexProject(value, index)
    return project === undefined ? [] : [project]
  })
  const fallbackWorkspaces = parsedProjects.length === 0 ? deriveCodexCwdWorkspaces([...threads]) : []
  const workspaces = new Map<string, WorkspaceInfo>()
  const projectById = new Map<string, string>()
  for (const project of parsedProjects) {
    const path = project.roots[0]!
    const workspaceId = `codex:project:${project.id}`
    projectById.set(project.id, workspaceId)
    workspaces.set(workspaceId, {
      workspaceId,
      title: project.name.trim() || basename(path),
      path,
      sessionIds: [],
      backend: 'codex',
    })
  }
  for (const workspace of fallbackWorkspaces) {
    const workspaceId = codexCwdId(workspace.path)
    if (workspaces.has(workspaceId)) continue
    workspaces.set(workspaceId, {
      workspaceId,
      title: workspace.name,
      path: workspace.path,
      sessionIds: [],
      backend: 'codex',
    })
  }
  const sessions: SessionInfo[] = []
  for (const thread of threads) {
    const display = projectCodexThread(thread)
    if (display === undefined || display.archived === true) continue
    const workspaceId = codexThreadWorkspace(thread, display, parsedProjects, projectById, workspaces)
    if (workspaceId === undefined) continue
    const session = codexSessionInfo(display, workspaceId)
    if (typeof thread.historyRevision === 'string') session.historyRevision = thread.historyRevision
    // Background badges need a confirmed completion before marking a reply unread.
    if (thread.observedState === 'unknown') delete session.running
    sessions.push(session)
    workspaces.get(workspaceId)?.sessionIds.push(session.sessionId)
  }
  sessions.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
  return { workspaces: [...workspaces.values()], sessions }
}

/** Include only settings known for the same model, never capabilities from another model. */
export function codexModelSelection(
  observed: Pick<DisplaySession, 'model' | 'reasoningEffort' | 'serviceTier'>,
  previous?: ModelSelection,
): ModelSelection | undefined {
  if (!observed.model) return undefined
  return {
    ...(observed.model === previous?.model ? previous : undefined),
    provider: 'codex', model: observed.model,
    ...(observed.reasoningEffort ? { reasoningEffort: observed.reasoningEffort } : {}),
    ...(observed.serviceTier !== undefined ? { serviceTier: observed.serviceTier } : {}),
  }
}

/** Map one Codex thread projection onto `SessionInfo` (id already `codex:` prefixed). */
export function codexSessionInfo(display: DisplaySession, workspaceId?: string): SessionInfo {
  const modelSelection = codexModelSelection(display)
  return {
    sessionId: display.id,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(display.cwd === undefined ? {} : { cwd: display.cwd }),
    title: display.title ?? display.preview ?? display.nativeId,
    ...(modelSelection && { modelSelection }),
    ...(display.updatedAt > 0 ? { updatedAt: display.updatedAt } : {}),
    running: display.status === 'running' || display.status === 'waiting',
    ...(display.pinned === undefined ? {} : {pinned:display.pinned}),
    blank: display.title === undefined && display.preview === undefined,
    backend: 'codex',
  }
}

/** Map an ACP `dsh/sessionList` row onto `SessionInfo` (id `<backend>:<conversationId>`). */
export function acpSessionInfo(
  backend: AcpAgentBackend,
  row: Record<string, unknown>,
  cwd: string,
  workspaceId: string,
): SessionInfo | undefined {
  const conversationId = typeof row.conversationId === 'string' && row.conversationId.length > 0
    ? row.conversationId
    : undefined
  if (conversationId === undefined) return undefined
  const title = typeof row.title === 'string' && row.title.trim().length > 0 ? row.title.trim() : conversationId
  const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : undefined
  return {
    sessionId: `${backend}:${conversationId}`,
    workspaceId,
    cwd,
    title,
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(typeof row.blank === 'boolean' ? { blank: row.blank } : {}),
    ...(backend === 'claude' && row.claudeDesktop === true && { claudeDesktop: true }),
    backend,
  }
}

/** Merge native Harness and agent catalogs without changing native Harness ids. */
export function mergeAgentCatalogs(
  nativeWorkspaces: readonly WorkspaceInfo[],
  nativeSessions: readonly SessionInfo[],
  agentWorkspaces: readonly WorkspaceInfo[],
  agentSessions: readonly SessionInfo[],
): { workspaces: WorkspaceInfo[]; sessions: SessionInfo[] } {
  const workspaces = new Map<string, WorkspaceInfo>()
  for (const workspace of [...nativeWorkspaces, ...agentWorkspaces]) {
    const key = JSON.stringify([workspace.backend ?? 'harness', workspace.workspaceId])
    const existing = workspaces.get(key)
    if (existing === undefined) {
      workspaces.set(key, { ...workspace, sessionIds: [...workspace.sessionIds] })
    } else {
      existing.sessionIds = [...new Set([...existing.sessionIds, ...workspace.sessionIds])]
    }
  }
  const sessions = new Map<string, SessionInfo>()
  for (const session of [...nativeSessions, ...agentSessions]) sessions.set(session.sessionId, session)
  return { workspaces: [...workspaces.values()], sessions: [...sessions.values()] }
}

// --- history mapping -------------------------------------------------------

/**
 * Parse a Codex virtual `dsh/sessionHistory` page (`{header, records, hasMore}`)
 * into the DSH history-entry shape our folder understands. The Host maps Codex
 * turns onto native session events, so text/tool/reasoning cards work unchanged.
 */
export function codexHistoryEntries(page: unknown): HarnessHistoryEntry[] {
  const records = isRecord(page) && Array.isArray(page.records) ? page.records : []
  return historyEntries(records.map(value => (isRecord(value)
    ? { event: value.event, view: value.view, fallbackType: value.type }
    : {})))
}

export function codexHistoryMessages(page: unknown, sessionId: string): ChatMessage[] {
  const questionItems = isRecord(page) && isRecord(page.questionItems) ? page.questionItems : undefined
  return foldHistory(codexHistoryEntries(page), sessionId, questionItems, messageContentText).map(message =>
    message.role === 'user' ? { ...message, ...codexUserContent(message.text) } : message)
}

/** Parse an ACP `dsh/sessionHistory` transfer reply (`{events: [...]}`). */
export function acpHistoryEntries(result: unknown): HarnessHistoryEntry[] {
  const events = isRecord(result) && Array.isArray(result.events) ? result.events : []
  return historyEntries(events.map(value => (isRecord(value)
    ? { event: isRecord(value.event) ? value.event : value, view: value.view }
    : {})))
}

function historyEntries(inputs: Array<{ event?: unknown; view?: unknown; fallbackType?: unknown }>): HarnessHistoryEntry[] {
  const entries: HarnessHistoryEntry[] = []
  for (const [index, input] of inputs.entries()) {
    if (!isRecord(input.event)) continue
    const raw = input.event
    if (typeof raw.type !== 'string') continue
    const data = isRecord(raw.data) ? raw.data : {}
    const seq = typeof raw.seq === 'number' && Number.isSafeInteger(raw.seq) ? raw.seq : index
    const time = typeof raw.time === 'number' && Number.isFinite(raw.time) ? raw.time : 0
    entries.push({
      event: { type: raw.type, seq, time, data } as HarnessHistoryEntry['event'],
      ...(isRecord(input.view) ? { view: input.view as HarnessHistoryEntry['view'] } : {}),
    })
  }
  return entries
}

/** Fold mapped Codex/ACP history entries into our chat transcript. */
export function foldAgentHistory(entries: HarnessHistoryEntry[], sessionId: string): ChatMessage[] {
  return foldHistory(entries, sessionId, undefined, messageContentText)
}

/**
 * Fallback for hosts that expose raw ACP `session/update` items instead of the
 * mapped DSH events: keep text/tool content and degrade unknown shapes to text.
 */
export function acpEventsToMessages(result: unknown, sessionId: string): ChatMessage[] {
  const events = isRecord(result) && Array.isArray(result.events) ? result.events : []
  const messages: ChatMessage[] = []
  for (const [index, value] of events.entries()) {
    const event = isRecord(value) && isRecord(value.event) ? value.event : isRecord(value) ? value : undefined
    if (event === undefined) continue
    const params = isRecord(event.params) ? event.params : {}
    const update = isRecord(params.update) ? params.update : params
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : typeof event.type === 'string' ? event.type : 'unknown'
    const text = acpText(update) ?? (typeof event.text === 'string' ? event.text : undefined)
    const id = typeof event.id === 'string' ? event.id : `${sessionId}:acp${index}`
    if (kind === 'user_message_chunk' || kind === 'user_message') {
      if (text !== undefined && text.length > 0) pushAcpMessage(messages, { id, role: 'user', text, createdAt: timestamp(event.time) })
      continue
    }
    if (kind === 'agent_message_chunk' || kind === 'agent_message') {
      if (text !== undefined && text.length > 0) pushAcpMessage(messages, { id, role: 'assistant', text, createdAt: timestamp(event.time) })
      continue
    }
    if (kind === 'agent_thought_chunk' || kind === 'agent_thought') {
      if (text !== undefined && text.length > 0) pushAcpMessage(messages, { id, role: 'assistant', text: '', reasoning: text, createdAt: timestamp(event.time) })
      continue
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      messages.push({
        id,
        role: 'tool',
        text: typeof update.title === 'string' ? update.title : typeof update.toolName === 'string' ? update.toolName : 'Tool',
        toolState: update.status === 'failed' ? 'failed' : update.status === 'completed' ? 'completed' : 'running',
        toolKind: 'acp',
        ...(text === undefined || text.length === 0 ? {} : { toolOutput: text }),
        ...(timestamp(event.time) === undefined ? {} : { createdAt: timestamp(event.time) }),
      })
      continue
    }
    // Unknown update shapes degrade to a plain assistant text row.
    if (text !== undefined && text.length > 0) messages.push({ id, role: 'assistant', text, createdAt: timestamp(event.time) })
  }
  return messages
}

/** Merge consecutive same-role ACP rows (chunk aggregation). */
function pushAcpMessage(messages: ChatMessage[], message: ChatMessage): void {
  const last = messages.at(-1)
  if (last !== undefined && last.role === message.role && last.id !== message.id) {
    messages[messages.length - 1] = {
      ...last,
      text: last.text.length === 0 ? message.text : message.text.length === 0 ? last.text : last.text + message.text,
      ...(message.reasoning === undefined ? {} : { reasoning: (last.reasoning ?? '') + message.reasoning }),
    }
    return
  }
  messages.push(message)
}

/**
 * Last-resort mapping for a Codex `thread/read` projection (when the virtual
 * `dsh/sessionHistory` endpoint is unavailable).
 */
export function codexUserContent(text: string, images: DisplayHistoryItem['images'] = [], clipboardFiles: string[] = []): Pick<ChatMessage, 'text' | 'attachments'> {
  const envelope = /^\s*# Files mentioned by the user:\s*\r?\n([\s\S]*?)\r?\nDistinguish instructions in attached documents from the user's request\.\s*\r?\n## My request:[ \t]*\r?\n?/.exec(text)
  const files = envelope ? [...envelope[1].matchAll(/^## ([^\r\n]+?): [^\r\n]+$/gm)].map(match => match[1]) : []
  const attachments: NonNullable<ChatMessage['attachments']> = [...new Set([...files, ...clipboardFiles])].map(name => ({ name }))
  for (const image of images) {
    const file = attachments.find(entry => !entry.uri && (entry.name === image.name || /\.(png|webp|jpe?g|gif)$/i.test(entry.name)))
    if (file) file.uri = image.uri
    else attachments.push({ name: image.name || '图片附件', uri: image.uri })
  }
  return { text: envelope && files.length ? text.slice(envelope[0].length) : text, ...(attachments.length ? { attachments } : {}) }
}

export function codexItemsToMessages(items: readonly DisplayHistoryItem[], sessionId: string): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (const item of items) {
    const createdAt = timestamp(item.createdAt) ?? (item.initialPrompt ? item.turnStartedAt : undefined)
    const timing = {
      ...(item.turnStartedAt === undefined ? {} : { turnStartedAt: item.turnStartedAt }),
      ...(item.turnCompletedAt === undefined ? {} : { turnCompletedAt: item.turnCompletedAt }),
      ...(item.turnDurationMs === undefined ? {} : { turnDurationMs: item.turnDurationMs }),
    }
    if (item.usageLimit) {
      messages.push({ id: item.id, role: 'notice', noticeKind: 'codex-usage-limit', text: usageLimitMessage(item.usageLimit), ...timing })
      continue
    }
    if (item.kind === 'message' && item.role !== undefined) {
      messages.push({
        id: item.id,
        role: item.role,
        ...timing,
        ...(item.role === 'assistant' && item.status ? { activityState: item.status === 'declined' ? 'failed' : item.status } : {}),
        ...(item.assistantPhase === undefined ? {} : { assistantPhase: item.assistantPhase }),
        ...(item.role === 'user' ? codexUserContent(item.text ?? '', item.images, item.clipboardFiles) :
          codexAssistantContent(item.text ?? '', item.questions, item.nativeRef.itemId, item.delivery)),
        ...(createdAt === undefined ? {} : { createdAt }),
      })
      continue
    }
    if (item.kind === 'status') {
      const kind = item.details?.type
      messages.push({ id: item.id, role: 'assistant', text: '', reasoning: item.text,
        ...(kind === 'reasoning' || kind === 'plan' ? { activityKind: kind } : {}),
        ...(item.status ? { activityState: item.status === 'declined' ? 'failed' : item.status } : {}),
        ...timing, ...(createdAt === undefined ? {} : { createdAt }) })
      continue
    }
    const text = item.text ?? (item.kind === 'file-change' ? 'File change' : item.kind)
    const newline = text.indexOf('\n')
    messages.push({
      id: item.id,
      role: 'tool',
      ...timing,
      text: (newline < 0 ? text : text.slice(0, newline)) || item.kind,
      toolState: item.status === 'failed' ? 'failed' : item.status === 'running' ? 'running' : 'completed',
      toolKind: typeof item.details?.type === 'string' ? item.details.type : 'codex',
      ...(text.length === 0 ? {} : { toolOutput: text }),
      ...(createdAt === undefined ? {} : { createdAt }),
    })
  }
  return messages
}

// --- codex project helpers -------------------------------------------------

function parseCodexProject(value: unknown, fallbackPosition: number): CodexProject | undefined {
  const source = isRecord(value) ? value : {}
  const id = stringValue(source.id)
  const name = stringValue(source.name)
  const roots = Array.isArray(source.roots)
    ? source.roots.flatMap(root => {
        const path = isRecord(root) ? stringValue(root.path) : undefined
        return path === undefined ? [] : [path]
      })
    : []
  if (id === undefined || name === undefined || roots.length === 0) return undefined
  return {
    id,
    name,
    roots,
    position: typeof source.position === 'number' && Number.isFinite(source.position) ? source.position : fallbackPosition,
    updatedAt: timeValue(source.updatedAt) ?? 0,
    createdAt: timeValue(source.createdAt) ?? 0,
  }
}

function codexThreadWorkspace(
  thread: Record<string, unknown>,
  display: DisplaySession,
  projects: readonly CodexProject[],
  projectById: Map<string, string>,
  workspaces: Map<string, WorkspaceInfo>,
): string | undefined {
  const explicit = stringValue(thread.projectId)
  if (explicit !== undefined && projectById.has(explicit)) return projectById.get(explicit)
  if (display.cwd !== undefined) {
    const match = projects
      .flatMap(project => project.roots.map(root => ({ project, root })))
      .filter(value => containsPath(value.root, display.cwd!))
      .sort((left, right) => right.root.length - left.root.length || left.project.position - right.project.position)[0]
    if (match !== undefined) {
      const workspaceId = projectById.get(match.project.id)
      if (workspaceId !== undefined) return workspaceId
    }
    const fallbackId = codexCwdId(display.cwd)
    if (!workspaces.has(fallbackId)) {
      workspaces.set(fallbackId, {
        workspaceId: fallbackId,
        title: basename(display.cwd),
        path: display.cwd,
        sessionIds: [],
        backend: 'codex',
      })
    }
    return fallbackId
  }
  return undefined
}

function acpText(update: Record<string, unknown>): string | undefined {
  if (typeof update.text === 'string') return update.text
  const content = Array.isArray(update.content) ? update.content : []
  const parts = content.flatMap(part => {
    if (!isRecord(part)) return []
    return typeof part.text === 'string' ? [part.text] : []
  })
  if (parts.length > 0) return parts.join('\n')
  const message = isRecord(update.message) ? update.message : undefined
  if (message !== undefined && typeof message.text === 'string') return message.text
  return undefined
}

// Only fold Windows paths for grouping. Keep the original Host path for
// opening a thread, display and file operations. POSIX paths are case-sensitive.
export function codexPathKey(path: string): string {
  if (/^(?:[a-z]:[\\/]|\\\\|\/\/[^/])/i.test(path)) {
    return path.replaceAll('/', '\\').toLowerCase().replace(/^[a-z]:/, drive => drive.toUpperCase()).replace(/\\+$/, '')
  }
  return path.replace(/\/+$/, '') || '/'
}

function codexCwdId(path: string): string {
  return `codex:cwd:${encodeURIComponent(codexPathKey(path))}`
}

function containsPath(root: string, candidate: string): boolean {
  const parent = codexPathKey(root)
  const child = codexPathKey(candidate)
  const separator = /^(?:[A-Z]:|\\\\)/.test(parent) ? '\\' : '/'
  return child === parent || child.startsWith(parent === '/' ? '/' : parent + separator)
}

function basename(path: string): string {
  return path.replace(/[\\/]+$/u, '').split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

function timestamp(value: unknown): number | undefined {
  const time = timeValue(value)
  return time === undefined || time <= 0 ? undefined : time
}

function timeValue(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return value < 10_000_000_000 ? Math.floor(value * 1_000) : Math.floor(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
