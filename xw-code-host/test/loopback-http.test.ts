import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import { loopbackRequestUrl } from '../src/loopback-http.ts'

// Exercise the CLI management API without binding sockets, opening files
// with user data, creating credentials or running any Agent commands.
const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../src/server.ts', import.meta.url))
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', platform: 'node' })
const load = compileFunction(code, ['module', 'require'])

async function management() {
  const server = Object.assign(new EventEmitter(), {
    listen(_port: number, _host: string, ready: () => void) { ready() },
    address: () => ({ port: 1234 }),
  })
  let handle: (req: object, res: object) => void
  const mocks = {
    loopbackRequestUrl,
    hostPath: () => '/',
    createServer: (listener: typeof handle) => { handle = listener; return server },
    detectAgents: async () => { throw new Error('private-probe-detail') },
    detectClaudeAdapter: () => ({}),
    readCodexSessions: async () => { throw new Error('private-session-detail') },
  }
  const entry = { exports: {} as { startServer(options: object): Promise<unknown> } }
  load(entry, (id: string) => ['node:path', 'node:crypto', '../package.json'].includes(id) ? require(id) : mocks)
  await entry.exports.startServer({ token: 'fixture-only' })
  return (url: string, headers: Record<string, string>, port = 1234, duplicates: Record<string, string[]> = {}) =>
    new Promise<{ status: number; headers: Record<string, string>; body: string }>(resolve => {
      let status = 0
      const result: Record<string, string> = {}
      handle({
        method: 'GET', url, headers, socket: { localAddress: '127.0.0.1', localPort: port },
        headersDistinct: { ...Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, [value]])), ...duplicates },
      }, {
        setHeader(key: string, value: string) { result[key.toLowerCase()] = value },
        writeHead(code: number) { status = code },
        end(body: string) { resolve({ status, headers: result, body }) },
      })
    })
}

test('local management checks destination and browser origin before health or token authorization', async () => {
  const get = await management()
  const host = 'localhost:1234'
  const origin = 'http://' + host
  const authorization = 'Bearer fixture-only'
  assert.equal((await get('/health', { host, origin })).status, 200)
  assert.equal((await get('/health', { host: 'localhost', origin: 'http://localhost' }, 80)).status, 200)
  assert.equal((await get('/health', { host: '127.0.0.1:80', origin: 'http://127.0.0.1' }, 80)).status, 200)
  assert.equal((await get('/health', {}, 80)).status, 403)
  assert.equal((await get('/health', { host }, 1234, { host: [host, host] })).status, 403)
  assert.equal((await get('/health', { host, origin }, 1234, { origin: [origin, origin] })).status, 403)
  assert.equal((await get('/health', { host: 'example.invalid:1234' })).status, 403)
  assert.equal((await get('/health', { host: 'localhost:80' })).status, 403)
  assert.equal((await get('//example.invalid/health', { host })).status, 403)
  assert.equal((await get('/agents', { host, authorization, origin: 'https://example.invalid' })).status, 403)
  assert.equal((await get('/agents', { host, authorization, 'sec-fetch-site': 'same-site' })).status, 403)
  assert.equal((await get('/agents', { host, origin })).status, 401)
  assert.equal((await get('/missing', { host, authorization })).status, 404)
  assert.equal((await get('/missing?token=fixture-only', { host })).status, 404)
  const result = await get('/agents', { host, authorization })
  assert.equal(result.status, 500)
  assert.equal(result.headers['cache-control'], 'no-store')
  assert.equal(result.headers['referrer-policy'], 'no-referrer')
  assert.doesNotMatch(result.body, /private-probe-detail/)
  const sessions = await get('/agents/codex/sessions', { host, authorization })
  assert.equal(sessions.status, 502)
  assert.doesNotMatch(sessions.body, /private-session-detail/)
})
