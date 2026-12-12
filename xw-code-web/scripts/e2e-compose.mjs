// Exercise the documented two-container deployment, using only a disposable
// project, loopback port and synthetic identities. Requires Docker Compose v2+.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

const project = 'xw-verify-' + randomUUID()
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise(resolve => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const email = 'compose@example.invalid'
const password = randomUUID()
const wsVersion = JSON.parse(readFileSync(new URL('../app/package.json', import.meta.url))).dependencies.ws
function compose(...args) {
  execFileSync('docker', ['compose', '-p', project, '-f', 'compose.yaml', ...args], {
    cwd: new URL('../app/deploy/', import.meta.url), windowsHide: true, stdio: 'inherit',
    env: { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1', DSH_WEB_BIND: '127.0.0.1', DSH_WEB_PORT: String(port),
      DSH_SERVER_ACCOUNT: email, DSH_SERVER_PASSWORD: password, DSH_SERVER_PUBLIC_URL: origin, XW_PUSH_SUBJECT: '' },
  })
}

async function ready() {
  for (let attempt = 0; attempt < 45; attempt++) {
    const health = await fetch(origin + '/healthz', { signal: AbortSignal.timeout(2000) }).catch(() => null)
    if (health?.ok) return
    await delay(1000)
  }
  throw new Error('Compose Web or Relay did not start')
}

async function post(route, body, token) {
  const res = await fetch(origin + '/api/v1/' + route, {
    method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body),
  })
  assert.equal(res.status, 200, route)
  return res.json()
}

async function hello(deviceId, accessToken) {
  const socket = new WebSocket(origin.replace('http:', 'ws:') + '/ws/v1/connect')
  try {
    const signal = AbortSignal.timeout(5000)
    await once(socket, 'open', { signal })
    const ack = once(socket, 'message', { signal })
    socket.send(JSON.stringify({ v: 1, id: randomUUID(), type: 'hello', timestamp: Date.now(),
      payload: { deviceId, role: 'host', accessToken, protocols: [1], capabilities: [] } }))
    assert.equal(JSON.parse((await ack)[0].data).type, 'hello.ack')
  } finally {
    socket.close()
  }
}

try {
  compose('up', '-d', '--build')
  await ready()
  compose('exec', '-T', 'server', 'node', '-e',
    "require('node:assert/strict').equal(require('ws/package.json').version, process.argv[1])", wsVersion)
  const html = await (await fetch(origin)).text()
  assert.match(html, /content="XW Code"/)
  const { token } = await post('auth/login', { email, password })
  const device = { role: 'host', deviceId: randomUUID(), name: 'Compose test', platform: 'win32',
    identityKey: randomBytes(32).toString('base64url'), clientVersion: '1.0.0' }
  const pair = await post('devices/register', { v: 1, device }, token)
  await hello(device.deviceId, pair.accessToken)
  compose('up', '-d', '--no-build', '--force-recreate')
  await ready()
  await hello(device.deviceId, pair.accessToken)
  console.log('PASS Compose login, registration, WebSocket and persisted pairing after recreation')
} finally {
  compose('down', '--volumes', '--rmi', 'local')
}
