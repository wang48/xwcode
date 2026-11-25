/**
 * Read-only Claude runtime: local Agent ACP adapter + Claude Code session scan.
 *
 * The adapter (`@agentclientprotocol/claude-agent-acp`) is installed **locally**
 * under `<package>/.work-agents` (never global) and spawned as a child process.
 * We run its `dist/index.js` with the current Node executable so Windows npm
 * `.cmd` shims are not needed, then perform the ACP handshake:
 *   initialize {protocolVersion, clientCapabilities, clientInfo}
 *   session/list (optional; newer adapters) or local catalog fallback
 *   session/load {sessionId, cwd, mcpServers:[]} (replays session/update events)
 *
 * The daemon never authenticates, never writes Claude config and never reads
 * credentials. If Claude is not logged in, the ACP error is reported as
 * `loginRequired` for the operator to resolve manually.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import manifest from '../../package.json' with { type: 'json' }
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { firstExisting, killChild, spawnCommand } from '../util/proc.ts'
import { JsonRpcPeer } from './jsonrpc.ts'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const WORK_AGENTS_DIR = join(PACKAGE_ROOT, '.work-agents')
export const CLAUDE_ADAPTER_PACKAGE = '@agentclientprotocol/claude-agent-acp'
const ADAPTER_ENTRY = join('node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js')

export interface ClaudeAdapterInfo {
  installed: boolean
  /** Absolute path to `dist/index.js` when the local package exists. */
  entry?: string
  version?: string
  /** PATH binary (only used for diagnostics; the local entry is preferred). */
  globalBinary?: string
  install: {
    command: string
    args: string[]
  }
}

export interface ClaudeSessionSummary {
  sessionId: string
  title?: string
  cwd?: string
  updatedAt?: number
  source: 'acp-session-list' | 'local-scan'
  transcriptEvents?: number
  textChars?: number
}

export interface ClaudeRuntimeResult {
  adapter: ClaudeAdapterInfo
  initialized: boolean
  authMethods: string[]
  loginRequired?: string
  sessions: ClaudeSessionSummary[]
  /** Sessions successfully replayed through ACP `session/load`. */
  loadedSessions?: number
  warnings: string[]
  elapsedMs: number
}

export interface ClaudeRuntimeOptions {
  timeoutMs?: number
  /** Max sessions to load via ACP (read-only replay). */
  loadLimit?: number
  env?: NodeJS.ProcessEnv
  /** Skip spawning the adapter (catalog scan only). */
  skipAcp?: boolean
}

/** Locate the locally installed ACP adapter and its npm plan. */
export function detectClaudeAdapter(env: NodeJS.ProcessEnv = process.env): ClaudeAdapterInfo {
  const entry = firstExisting([
    join(WORK_AGENTS_DIR, ADAPTER_ENTRY),
    join(PACKAGE_ROOT, ADAPTER_ENTRY),
  ])
  const globalBinary = firstExisting([
    join(env.APPDATA ?? '', 'npm', 'claude-agent-acp.cmd'),
    '/usr/local/bin/claude-agent-acp',
    '/opt/homebrew/bin/claude-agent-acp',
  ])
  let version: string | undefined
  const packageJson = join(WORK_AGENTS_DIR, 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'package.json')
  if (existsSync(packageJson)) {
    try {
      version = (JSON.parse(readFileSync(packageJson, 'utf8')) as { version?: string }).version
    } catch {
      version = undefined
    }
  }
  return {
    installed: entry !== undefined,
    ...(entry === undefined ? {} : { entry }),
    ...(version === undefined ? {} : { version }),
    ...(globalBinary === undefined ? {} : { globalBinary }),
    install: {
      command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
      args: ['install', '--prefix', '.work-agents', CLAUDE_ADAPTER_PACKAGE],
    },
  }
}

/** Install the adapter locally (dry-run supported; explicit confirm required). */
export async function installClaudeAdapter(options: {
  dryRun?: boolean
  confirm?: boolean
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void
  timeoutMs?: number
} = {}): Promise<{ dryRun: boolean; command: string; args: string[]; code?: number | null; stdout?: string; stderr?: string }> {
  const info = detectClaudeAdapter()
  if (options.dryRun === true) {
    return { dryRun: true, command: info.install.command, args: info.install.args }
  }
  if (options.confirm !== true) {
    throw new Error('Refusing to install the Claude ACP adapter without explicit confirmation (--yes / confirm: true).')
  }
  const result = await spawnCommand(info.install.command, info.install.args, {
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
    ...(options.onLine === undefined ? {} : {
      onOutput: (chunk, stream) => {
        for (const line of chunk.split(/\r?\n/u)) if (line.length > 0) options.onLine!(line, stream)
      },
    }),
  })
  return {
    dryRun: false,
    command: info.install.command,
    args: info.install.args,
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

/** Claude Code config directory (read-only; never written by this daemon). */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ?? join(env.USERPROFILE ?? env.HOME ?? homedir(), '.claude')
}

interface ClaudeSessionLine {
  type?: string
  sessionId?: string
  cwd?: string
  timestamp?: string
  message?: { role?: string; content?: unknown }
  content?: unknown
}

/**
 * Scan `<config>/projects/**\/*.jsonl` for Claude Code sessions (read-only).
 * Subagent transcripts (`agent-*.jsonl`) are ignored.
 */
export async function discoverClaudeSessions(options: {
  configDir?: string
  limit?: number
} = {}): Promise<ClaudeSessionSummary[]> {
  const configDir = options.configDir ?? claudeConfigDir()
  const projectsDir = join(configDir, 'projects')
  if (!existsSync(projectsDir)) return []
  const files: Array<{ path: string; mtime: number }> = []
  for (const project of await readdir(projectsDir, { withFileTypes: true }).catch(() => [])) {
    if (!project.isDirectory()) continue
    const dir = join(projectsDir, project.name)
    for (const file of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!file.isFile() || !file.name.endsWith('.jsonl') || file.name.startsWith('agent-')) continue
      const path = join(dir, file.name)
      try {
        const info = await stat(path)
        files.push({ path, mtime: info.mtimeMs })
      } catch {
        // Ignore files that disappear between readdir and stat.
      }
    }
  }
  files.sort((left, right) => right.mtime - left.mtime)
  const limit = options.limit ?? 20
  const sessions: ClaudeSessionSummary[] = []
  for (const file of files.slice(0, limit)) {
    const summary = await readClaudeSessionFile(file.path, file.mtime)
    if (summary !== undefined) sessions.push(summary)
  }
  return sessions
}

async function readClaudeSessionFile(path: string, mtime: number): Promise<ClaudeSessionSummary | undefined> {
  const sessionId = path.split(/[\\/]/u).at(-1)?.replace(/\.jsonl$/u, '')
  if (sessionId === undefined || sessionId.length === 0) return undefined
  let cwd: string | undefined
  let title: string | undefined
  let updatedAt: number | undefined
  let lineCount = 0
  try {
    const reader = createInterface({ input: createReadStream(path, { encoding: 'utf8', start: 0 }) })
    for await (const line of reader) {
      lineCount += 1
      if (lineCount > 5_000) break
      const record = parseClaudeLine(line)
      if (record === undefined) continue
      if (record.cwd !== undefined && cwd === undefined) cwd = record.cwd
      if (record.timestamp !== undefined) {
        const time = Date.parse(record.timestamp)
        if (Number.isFinite(time)) updatedAt = time
      }
      if (title === undefined && record.type === 'user') title = claudeUserText(record)?.slice(0, 160)
    }
    reader.close()
  } catch {
    return undefined
  }
  return {
    sessionId,
    ...(title === undefined ? {} : { title }),
    ...(cwd === undefined ? {} : { cwd }),
    updatedAt: updatedAt ?? mtime,
    source: 'local-scan',
  }
}

function parseClaudeLine(line: string): ClaudeSessionLine | undefined {
  try {
    const value = JSON.parse(line) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as ClaudeSessionLine : undefined
  } catch {
    return undefined
  }
}

function claudeUserText(record: ClaudeSessionLine): string | undefined {
  const content = record.message?.content ?? record.content
  if (typeof content === 'string') return normalizeWhitespace(content)
  if (Array.isArray(content)) {
    const text = content.flatMap(part => (isRecord(part) && typeof part.text === 'string' ? [part.text] : [])).join(' ')
    return text.length === 0 ? undefined : normalizeWhitespace(text)
  }
  return undefined
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

/** Read real Claude sessions; tries ACP first, local catalog as fallback. */
export async function readClaudeSessions(options: ClaudeRuntimeOptions = {}): Promise<ClaudeRuntimeResult> {
  const startedAt = Date.now()
  const adapter = detectClaudeAdapter(options.env ?? process.env)
  const warnings: string[] = []
  const local = await discoverClaudeSessions({ limit: options.loadLimit ?? 10 }).catch(() => [])
  const sessions: ClaudeSessionSummary[] = [...local]
  const result: ClaudeRuntimeResult = {
    adapter,
    initialized: false,
    authMethods: [],
    sessions,
    warnings,
    elapsedMs: 0,
  }
  if (options.skipAcp === true || !adapter.installed || adapter.entry === undefined) {
    if (!adapter.installed) warnings.push(`Claude ACP adapter is not installed; run ${adapter.install.command} ${adapter.install.args.join(' ')}`)
    result.elapsedMs = Date.now() - startedAt
    return result
  }

  const timeoutMs = options.timeoutMs ?? 20_000
  let child: ChildProcess | undefined
  const notifications: Array<{ method: string; params: unknown }> = []
  const peer = (() => {
    child = spawn(process.execPath, [adapter.entry!], {
      cwd: PACKAGE_ROOT,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return new JsonRpcPeer(child, {
      label: 'claude-agent-acp',
      defaultTimeoutMs: timeoutMs,
      onNotification: (method, params) => notifications.push({ method, params }),
      onRequest: (method) => {
        if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } }
        return undefined
      },
    })
  })()
  try {
    const init = await peer.request<{
      protocolVersion?: number
      authMethods?: Array<{ id?: string; name?: string }>
      agentCapabilities?: Record<string, unknown>
    }>('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: manifest.name, version: manifest.version },
    }, timeoutMs)
    result.initialized = true
    result.authMethods = Array.isArray(init?.authMethods)
      ? init.authMethods.flatMap(entry => (typeof entry?.id === 'string' ? [entry.id] : []))
      : []

    const listed = await peer.requestOptional<{ sessions?: unknown[]; items?: unknown[] }>('session/list', {}, timeoutMs)
    if (listed !== undefined) {
      const rows = Array.isArray(listed.sessions) ? listed.sessions : Array.isArray(listed.items) ? listed.items : []
      for (const row of rows) {
        if (!isRecord(row) || typeof row.sessionId !== 'string') continue
        sessions.push({
          sessionId: row.sessionId,
          ...(typeof row.title === 'string' ? { title: row.title } : {}),
          ...(typeof row.cwd === 'string' ? { cwd: row.cwd } : {}),
          ...(typeof row.updatedAt === 'number' ? { updatedAt: row.updatedAt } : {}),
          source: 'acp-session-list',
        })
      }
    } else {
      warnings.push('ACP session/list is not implemented by this adapter; using read-only local Claude session scan.')
    }

    // Replay up to `loadLimit` sessions through ACP `session/load`.
    const loadLimit = options.loadLimit ?? 3
    let loadedSessions = 0
    for (const session of sessions.slice(0, loadLimit)) {
      if (session.cwd === undefined) continue
      const before = notifications.length
      try {
        await peer.request('session/load', {
          sessionId: session.sessionId,
          cwd: session.cwd,
          mcpServers: [],
        }, timeoutMs)
        loadedSessions += 1
        // ACP replays the transcript as session/update notifications; give the
        // adapter a short bounded window to flush them before counting.
        await new Promise(resolveDelay => setTimeout(resolveDelay, 800))
        const updates = notifications.slice(before).filter(item => item.method === 'session/update')
        session.transcriptEvents = updates.length
        session.textChars = updates.reduce((sum, item) => sum + updateTextChars(item.params), 0)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/auth|login|credential|sign in/iu.test(message)) {
          result.loginRequired = message.slice(0, 500)
          warnings.push(`session/load requires Claude login: ${message.slice(0, 200)}`)
        } else {
          warnings.push(`session/load ${session.sessionId} failed: ${message.slice(0, 200)}`)
        }
      }
    }
    if (loadedSessions > 0) result.loadedSessions = loadedSessions
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/auth|login|credential|sign in/iu.test(message)) {
      result.loginRequired = message.slice(0, 500)
      warnings.push(`ACP initialize requires Claude login: ${message.slice(0, 200)}`)
    } else {
      warnings.push(`ACP initialize failed: ${message.slice(0, 300)}`)
    }
  } finally {
    peer.close()
    killChild(child)
    result.elapsedMs = Date.now() - startedAt
  }
  return result
}

function updateTextChars(params: unknown): number {
  const record = isRecord(params) ? params : {}
  const update = isRecord(record.update) ? record.update : record
  const content = Array.isArray(update.content) ? update.content : []
  return content.reduce((sum, part) => sum + (isRecord(part) && typeof part.text === 'string' ? part.text.length : 0), 0)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
