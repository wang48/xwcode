/**
 * Read-only Codex runtime: spawn `codex app-server` (stdio JSON-RPC), run the
 * documented `initialize` handshake and list threads/projects.
 *
 * Method contract mirrors the MIT ds-harness-remote Host adapter:
 *   initialize {clientInfo, capabilities:{experimentalApi,mcpServerOpenaiFormElicitation}}
 *   initialized (notification)
 *   thread/list {limit, sortKey:'updated_at', sortDirection:'desc', archived:false}
 *   project/list {limit} (optional in older App Server builds)
 *
 * The daemon never prompts, never writes Codex data and never kills anything by
 * pid: it only reads catalogs and closes the child it spawned.
 */
import { createReadStream, existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnLongLived, killChild, resolveBinary } from '../util/proc.ts'
import { JsonRpcPeer } from './jsonrpc.ts'
import manifest from '../../package.json' with { type: 'json' }

type SqliteDatabase = {
  prepare(query: string): { all(): unknown[] }
  close(): void
}
type SqliteConstructor = new (path: string, options?: { readOnly?: boolean }) => SqliteDatabase

export interface CodexProjectSummary {
  projectId: string
  name?: string
  roots: string[]
}

export interface CodexSessionSummary {
  threadId: string
  title?: string
  preview?: string
  cwd?: string
  updatedAt?: number
  createdAt?: number
  status?: string
}

export interface CodexRuntimeResult {
  binary: string
  initialized: boolean
  serverName?: string
  serverVersion?: string
  threads: CodexSessionSummary[]
  projects: CodexProjectSummary[]
  /** Where the thread catalog came from. */
  catalogSource: 'app-server' | 'local-index'
  hasMore?: boolean
  warnings: string[]
  elapsedMs: number
}

export interface CodexRuntimeOptions {
  binary?: string
  binaryPath?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  limit?: number
}

/** First `data` array of a catalog response projected into summaries. */
export function projectCodexThreads(result: unknown): CodexSessionSummary[] {
  if (!isRecord(result) || !Array.isArray(result.data)) return []
  return result.data.flatMap(value => {
    if (!isRecord(value) || typeof value.id !== 'string') return []
    return [{
      threadId: value.id,
      ...(typeof value.name === 'string' && value.name.length > 0 ? { title: value.name } : {}),
      ...(typeof value.preview === 'string' && value.preview.length > 0 ? { preview: value.preview } : {}),
      ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
      ...(typeof value.updatedAt === 'number' ? { updatedAt: normalizeTimestamp(value.updatedAt) } : {}),
      ...(typeof value.createdAt === 'number' ? { createdAt: normalizeTimestamp(value.createdAt) } : {}),
      ...(typeof value.status === 'string' ? { status: value.status } : isRecord(value.status) && typeof value.status.type === 'string' ? { status: value.status.type } : {}),
    }]
  })
}

/** Projects (`project/list`) projected into summaries. */
export function projectCodexProjects(result: unknown): CodexProjectSummary[] {
  if (!isRecord(result) || !Array.isArray(result.data)) return []
  return result.data.flatMap(value => {
    if (!isRecord(value) || typeof value.id !== 'string') return []
    const roots = Array.isArray(value.roots)
      ? value.roots.flatMap(root => (isRecord(root) && typeof root.path === 'string' ? [root.path] : []))
      : []
    return [{
      projectId: value.id,
      ...(typeof value.name === 'string' && value.name.length > 0 ? { name: value.name } : {}),
      roots,
    }]
  })
}

/** Spawn Codex App Server and read its catalogs; always closes the child. */
export async function readCodexSessions(options: CodexRuntimeOptions = {}): Promise<CodexRuntimeResult> {
  const startedAt = Date.now()
  const timeoutMs = options.timeoutMs ?? 20_000
  const binaryName = options.binary ?? 'codex'
  const resolved = options.binaryPath === undefined
    ? resolveBinary(binaryName)
    : { command: options.binaryPath, shellShim: false as const, source: 'path' as const }
  if (resolved === undefined) {
    throw new Error(`\`${binaryName}\` was not found in PATH or common install dirs.`)
  }
  const warnings: string[] = []
  const child = spawnLongLived(resolved.command, ['app-server'], {
    ...(options.env === undefined ? {} : { env: options.env }),
  })
  const peer = new JsonRpcPeer(child, { label: 'codex app-server', defaultTimeoutMs: timeoutMs })
  try {
    const init = await peer.request<{ userAgent?: string; platform?: string }>('initialize', {
      clientInfo: { name: manifest.name, title: 'XW Code Host', version: manifest.version },
      capabilities: { experimentalApi: true, mcpServerOpenaiFormElicitation: false },
    }, timeoutMs)
    peer.notify('initialized', {})
    const limit = options.limit ?? 20
    const threadResult = await peer.request<{ data?: unknown[]; nextCursor?: string }>('thread/list', {
      limit,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      archived: false,
    }, timeoutMs)
    const projects = await peer.requestOptional<{ data?: unknown[] }>('project/list', { limit }, timeoutMs)
      .catch(() => undefined)
    if (projects === undefined) warnings.push('project/list is not available on this App Server build (cwd fallback only).')
    let threads = projectCodexThreads(threadResult)
    let catalogSource: CodexRuntimeResult['catalogSource'] = 'app-server'
    if (threads.length === 0) {
      // Some App Server builds (observed: codex-cli 0.106 while the CLI's own
      // history DB has threads) return an empty `thread/list` even though the
      // local Codex state has real threads. Fall back to the read-only local
      // index so the operator still sees the actual threads.
      const fallback = await readCodexLocalIndex({ limit, ...(options.env === undefined ? {} : { env: options.env }) })
      if (fallback.length > 0) {
        threads = fallback
        catalogSource = 'local-index'
        warnings.push(`app-server thread/list returned no threads; read ${fallback.length} thread(s) from the read-only local Codex index.`)
      }
    }
    return {
      binary: resolved.command,
      initialized: true,
      ...(typeof init?.userAgent === 'string' ? { serverName: init.userAgent } : {}),
      threads,
      projects: projectCodexProjects(projects),
      catalogSource,
      ...(typeof threadResult?.nextCursor === 'string' ? { hasMore: true } : {}),
      warnings,
      elapsedMs: Date.now() - startedAt,
    }
  } finally {
    peer.close()
    killChild(child)
  }
}

/**
 * Read-only fallback catalog: the Codex `threads` table in `state_*.sqlite`
 * (node:sqlite), then `session_index.jsonl`. Nothing is written.
 */
export async function readCodexLocalIndex(options: {
  limit?: number
  env?: NodeJS.ProcessEnv
} = {}): Promise<CodexSessionSummary[]> {
  const env = options.env ?? process.env
  const home = env.CODEX_HOME ?? join(env.USERPROFILE ?? env.HOME ?? homedir(), '.codex')
  const limit = options.limit ?? 20
  const database = await readCodexDatabase(home, limit)
  if (database.length > 0) return database
  return readCodexSessionIndex(home, limit)
}

async function readCodexDatabase(home: string, limit: number): Promise<CodexSessionSummary[]> {
  let DatabaseSync: SqliteConstructor | undefined
  try {
    const sqlite = await import('node:sqlite') as { DatabaseSync?: SqliteConstructor }
    DatabaseSync = sqlite.DatabaseSync
  } catch {
    return []
  }
  if (DatabaseSync === undefined) return []
  const candidates = (await readdir(home).catch(() => []))
    .filter(name => /^state_\d+\.sqlite$/u.test(name))
    .sort()
  for (const name of candidates.reverse()) {
    let db: SqliteDatabase | undefined
    try {
      db = new DatabaseSync(join(home, name), { readOnly: true })
    } catch {
      continue
    }
    try {
      const rows = db.prepare(
        `SELECT id, title, first_user_message, cwd, updated_at, created_at, archived, source
         FROM threads ORDER BY updated_at DESC LIMIT ${Math.max(1, Math.min(limit, 100))}`,
      ).all()
      const threads = rows.flatMap(row => {
        if (!isRecord(row) || typeof row.id !== 'string') return []
        return [{
          threadId: row.id,
          ...(typeof row.title === 'string' && row.title.length > 0 ? { title: row.title }
            : typeof row.first_user_message === 'string' && row.first_user_message.length > 0 ? { preview: row.first_user_message.slice(0, 160) } : {}),
          ...(typeof row.cwd === 'string' && row.cwd.length > 0 ? { cwd: row.cwd } : {}),
          ...(typeof row.updated_at === 'number' ? { updatedAt: normalizeTimestamp(row.updated_at) } : {}),
          ...(typeof row.created_at === 'number' ? { createdAt: normalizeTimestamp(row.created_at) } : {}),
          ...(row.archived === 1 ? { status: 'archived' } : typeof row.source === 'string' ? { status: row.source } : {}),
        }]
      })
      if (threads.length > 0) return threads
    } catch {
      // Table/schema differs between Codex builds; try the next candidate.
    } finally {
      try { db.close() } catch {}
    }
  }
  return []
}

async function readCodexSessionIndex(home: string, limit: number): Promise<CodexSessionSummary[]> {
  const path = join(home, 'session_index.jsonl')
  if (!existsSync(path)) return []
  const rows: CodexSessionSummary[] = []
  try {
    const reader = createInterface({ input: createReadStream(path, { encoding: 'utf8' }) })
    for await (const line of reader) {
      if (rows.length >= limit) break
      let record: unknown
      try { record = JSON.parse(line) } catch { continue }
      if (!isRecord(record) || typeof record.id !== 'string') continue
      const updatedAt = typeof record.updated_at === 'string' ? Date.parse(record.updated_at) : undefined
      rows.push({
        threadId: record.id,
        ...(typeof record.thread_name === 'string' ? { title: record.thread_name.slice(0, 160) } : {}),
        ...(updatedAt !== undefined && Number.isFinite(updatedAt) ? { updatedAt } : {}),
      })
    }
    reader.close()
  } catch {
    return []
  }
  return rows
}

function normalizeTimestamp(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return value < 10_000_000_000 ? Math.floor(value * 1_000) : Math.floor(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
