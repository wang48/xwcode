#!/usr/bin/env node
// Test-only stand-in for the standalone Host (M5 Phase 2a desktop integration).
//
// The real host is xw-code-host/dist/standalone.mjs (task-46/47). Until it ships,
// scripts/prepare-server.mjs copies this file to resources/host/stub-host.mjs and the
// desktop app exercises the WHOLE host lifecycle against it: spawn, health polling,
// tray status, restart and graceful shutdown. It never connects to the Relay Server
// (no relay/Noise handshake) — it only proves the desktop <-> Host env contract:
//
//   DSH_SERVER_URL, DSH_SERVER_ACCOUNT, DSH_SERVER_PASSWORD,
//   DSH_HOST_NAME, DSH_HOST_DATA_DIR, DSH_HOST_FORCE_RELAY, DSH_HOST_HEALTH_PORT
//
// Endpoints: GET /health, GET /agents. Graceful exit on SIGTERM/SIGINT or an IPC
// {type:"shutdown"} message from the Electron main process.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const VERSION = '0.1.0-stub'
const log = message => console.log(`[stub-host] ${message}`)

const env = {
  serverUrl: process.env.DSH_SERVER_URL ?? '',
  account: process.env.DSH_SERVER_ACCOUNT ?? '',
  password: process.env.DSH_SERVER_PASSWORD ?? '',
  name: process.env.DSH_HOST_NAME ?? '',
  dataDir: process.env.DSH_HOST_DATA_DIR ?? '',
  forceRelay: process.env.DSH_HOST_FORCE_RELAY === '1',
  healthPort: Number(process.env.DSH_HOST_HEALTH_PORT ?? 0),
}

const missing = Object.entries({
  DSH_SERVER_URL: env.serverUrl,
  DSH_SERVER_ACCOUNT: env.account,
  DSH_SERVER_PASSWORD: env.password,
  DSH_HOST_NAME: env.name,
  DSH_HOST_DATA_DIR: env.dataDir,
  DSH_HOST_HEALTH_PORT: String(env.healthPort || ''),
})
  .filter(([, value]) => !value)
  .map(([key]) => key)
if (missing.length > 0) {
  console.error(`[stub-host] missing required env: ${missing.join(', ')}`)
  process.exit(2)
}

fs.mkdirSync(env.dataDir, { recursive: true })
const stateFile = path.join(env.dataDir, 'stub-state.json')
const previous = (() => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  } catch {
    return null
  }
})()
const deviceId = previous?.deviceId ?? crypto.randomUUID()
const startedAt = Date.now()
fs.writeFileSync(
  stateFile,
  JSON.stringify(
    { mode: 'stub', deviceId, hostName: env.name, serverUrl: env.serverUrl, forceRelay: env.forceRelay, updatedAt: new Date().toISOString() },
    null,
    2,
  ),
  { mode: 0o600 },
)

log(`starting stub host ${VERSION}`)
log(`  server: ${env.serverUrl} (forceRelay=${env.forceRelay})`)
log(`  host:   ${env.name} (deviceId ${deviceId})`)
log(`  data:   ${env.dataDir}`)
log(`  health: http://127.0.0.1:${env.healthPort}/health`)
log('  relay:  skipped (stub host does not open a relay connection)')

const backends = [
  { backend: 'stub-agent', installed: true, version: VERSION, status: 'available', note: 'stand-in until the real standalone host ships' },
]

let serverReachable = null
fetch(`${env.serverUrl}/healthz`)
  .then(response => {
    serverReachable = response.ok
    log(`server reachable: ${response.status}`)
  })
  .catch(error => {
    serverReachable = false
    log(`server unreachable: ${error.message}`)
  })

let stopping = false
const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://stub-host.local')
  if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        status: 'ok',
        mode: 'stub',
        version: VERSION,
        deviceId,
        hostName: env.name,
        serverUrl: env.serverUrl,
        serverReachable,
        forceRelay: env.forceRelay,
        uptimeMs: Date.now() - startedAt,
        backends,
      }),
    )
    return
  }
  if (req.method === 'GET' && url.pathname === '/agents') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ items: backends, mode: 'stub' }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'not found', note: 'stub host only implements /health and /agents' }))
})

function shutdown(reason) {
  if (stopping) return
  stopping = true
  log(`shutting down (${reason})`)
  server.close(() => {
    log('stopped cleanly')
    process.exit(0)
  })
  // Do not hang the parent if a socket keeps the server open.
  setTimeout(() => process.exit(0), 1500).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('message', message => {
  if (message && typeof message === 'object' && message.type === 'shutdown') shutdown('ipc')
})

server.on('error', error => {
  console.error(`[stub-host] listen error: ${error.message}`)
  process.exit(1)
})
server.listen(env.healthPort, '127.0.0.1', () => {
  log(`health server listening on 127.0.0.1:${env.healthPort}`)
})
