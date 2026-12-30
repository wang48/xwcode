/**
 * Loopback HTTP API for the standalone Host daemon.
 *
 * Binds 127.0.0.1 only and requires a bearer token from a local token file
 * (or `?token=` for SSE/EventSource clients). Endpoints are read-only except
 * install/upgrade, which require an explicit `confirm: true` body.
 */
import { timingSafeEqual, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { detectClaudeAdapter, installClaudeAdapter, readClaudeSessions } from './agent-runtimes/claude.ts'
import { readCodexSessions } from './agent-runtimes/codex.ts'
import { detectAgents } from './agents/inventory.ts'
import { formatCommand, manageAgent } from './agents/manage.ts'
import manifest from '../package.json' with { type: 'json' }
import { hostPath } from './default-paths.ts'
import { loopbackRequestUrl } from './loopback-http.ts'

export const HOST_VERSION = manifest.version
const DEFAULT_TOKEN_FILE = hostPath(process.cwd(), '-token')

export interface HostServerOptions {
  port?: number
  tokenPath?: string
  token?: string
}

export interface HostServer {
  server: Server
  url: string
  port: number
  token: string
  tokenPath: string
  close(): Promise<void>
}

/** Read the shared loopback token, creating it on first run (mode 600). */
export function ensureToken(tokenPath: string = DEFAULT_TOKEN_FILE): string {
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, 'utf8').trim()
    if (existing.length >= 16) return existing
  }
  const token = randomBytes(24).toString('hex')
  mkdirSync(dirname(tokenPath), { recursive: true })
  writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  try { chmodSync(tokenPath, 0o600) } catch {}
  return token
}

export async function startServer(options: HostServerOptions = {}): Promise<HostServer> {
  const tokenPath = options.tokenPath ?? DEFAULT_TOKEN_FILE
  const token = options.token ?? ensureToken(tokenPath)
  const server = createServer((request, response) => {
    void handleRequest(request, response, token).catch(() => {
      sendJson(response, 500, { error: 'Local Host request failed.' })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    token,
    tokenPath,
    close: () => new Promise<void>((resolve, reject) => server.close(error => (error === undefined ? resolve() : reject(error)))),
  }
}

async function handleRequest(request: IncomingMessage, response: ServerResponse, token: string): Promise<void> {
  const url = loopbackRequestUrl(request, response)
  if (!url) {
    sendJson(response, 403, { error: 'Forbidden' })
    return
  }
  if (url.pathname === '/health' && request.method === 'GET') {
    sendJson(response, 200, {
      ok: true,
      name: 'xw-code-host',
      version: HOST_VERSION,
      node: process.version,
      platform: process.platform,
      pid: process.pid,
      uptime: Math.round(process.uptime()),
    })
    return
  }
  if (!authorized(request, url, token)) {
    sendJson(response, 401, { error: 'Unauthorized: provide the loopback token as a Bearer header or ?token=.' })
    return
  }
  const segments = url.pathname.split('/').filter(Boolean)

  if (request.method === 'GET' && segments.length === 1 && segments[0] === 'agents') {
    const includeLatest = url.searchParams.get('latest') === '1'
    const [items, claudeAdapter] = await Promise.all([
      detectAgents({ includeLatest }),
      Promise.resolve(detectClaudeAdapter()),
    ])
    sendJson(response, 200, { items, claudeAdapter })
    return
  }

  if (request.method === 'GET' && segments.length === 3 && segments[0] === 'agents' && segments[2] === 'sessions') {
    const backend = decodeURIComponent(segments[1]!)
    if (backend === 'codex') {
      try {
        const result = await readCodexSessions({ limit: limitParam(url, 20) })
        sendJson(response, 200, result)
      } catch {
        sendJson(response, 502, { error: 'Could not read Codex sessions.' })
      }
      return
    }
    if (backend === 'claude') {
      const result = await readClaudeSessions({
        loadLimit: limitParam(url, 3),
        ...(url.searchParams.get('skipAcp') === '1' ? { skipAcp: true } : {}),
      })
      sendJson(response, 200, result)
      return
    }
    sendJson(response, 400, { error: `Sessions are only exposed for codex/claude, not ${backend}.` })
    return
  }

  if (request.method === 'POST' && segments.length === 3 && segments[0] === 'agents'
    && (segments[2] === 'install' || segments[2] === 'upgrade')) {
    const backend = decodeURIComponent(segments[1]!)
    const action = segments[2] as 'install' | 'upgrade'
    const body: Record<string, unknown> = await readJsonBody(request).catch(() => ({}))
    const dryRun = body.dryRun === true
    if (backend === 'claude-adapter') {
      streamServerEvents(response, async emit => {
        const plan = detectClaudeAdapter().install
        emit('plan', { command: plan.command, args: plan.args })
        if (dryRun) { emit('done', { dryRun: true }); return }
        const result = await installClaudeAdapter({
          confirm: body.confirm === true,
          onLine: (line, stream) => emit('line', { line, stream }),
        })
        emit('done', result)
      })
      return
    }
    streamServerEvents(response, async emit => {
      try {
        if (dryRun) {
          const result = await manageAgent(backend, action, { dryRun: true })
          emit('plan', { plan: formatCommand(result.plan), kind: result.plan.command.kind })
          emit('done', { dryRun: true })
          return
        }
        const result = await manageAgent(backend, action, {
          confirm: body.confirm === true,
          onLine: (line, stream) => emit('line', { line, stream }),
        })
        emit('done', { code: result.code, timedOut: result.timedOut ?? false })
      } catch (error) {
        emit('error', { message: error instanceof Error ? error.message : String(error) })
      }
    })
    return
  }

  sendJson(response, 404, { error: `No route for ${request.method ?? 'GET'} ${url.pathname}` })
}

function authorized(request: IncomingMessage, url: URL, token: string): boolean {
  const header = request.headers.authorization ?? ''
  const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : ''
  const candidate = bearer.length > 0 ? bearer : (url.searchParams.get('token') ?? '')
  if (candidate.length === 0) return false
  const a = Buffer.from(candidate)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function limitParam(url: URL, fallback: number): number {
  const raw = Number.parseInt(url.searchParams.get('limit') ?? '', 10)
  return Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, 100) : fallback
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    if (chunks.reduce((sum, part) => sum + part.length, 0) > 64 * 1024) throw new Error('Request body is too large.')
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text.length === 0) return {}
  const value = JSON.parse(text) as unknown
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** Stream one operation as Server-Sent Events (`event: <name>` + JSON data). */
function streamServerEvents(
  response: ServerResponse,
  run: (emit: (event: string, data: unknown) => void) => Promise<void>,
): void {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
  })
  const emit = (event: string, data: unknown): void => {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  void run(emit)
    .catch(error => emit('error', { message: error instanceof Error ? error.message : String(error) }))
    .finally(() => response.end())
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = `${JSON.stringify(body)}\n`
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  })
  response.end(payload)
}
