import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { WebSocketServer } = createRequire(import.meta.url)('ws')
const { SharedCodexAppServerClient } = await import(new URL('../src/codex-shared-client.mjs', import.meta.url).href)

test('Host authenticates locally, correlates concurrent requests and disconnects only its own socket', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xw-shared-codex-'))
  const tokenFile = join(dir, 'token')
  const token = 'test-only-token'
  await writeFile(tokenFile, token + '\n')
  t.after(() => rm(dir, {recursive: true, force: true}))
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1',
    verifyClient: ({ req }: {req: IncomingMessage}) => req.headers.authorization === 'Bearer ' + token })
  await once(server, 'listening')
  const endpoint = 'ws://127.0.0.1:' + server.address().port
  t.after(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(resolve) }))
  server.on('connection', (socket: { send: (data: string) => void, on: (name: string, handle: (data: Buffer) => void) => void }) => {
    socket.on('message', data => {
      const message = JSON.parse(data.toString())
      if (message.id === undefined || message.method === 'hold') return
      const reply = () => socket.send(JSON.stringify({ id: message.id, result: message.method }))
      if (message.method === 'slow') setTimeout(reply, 20)
      else reply()
    })
  })
  const first = new SharedCodexAppServerClient(endpoint, tokenFile)
  const second = new SharedCodexAppServerClient(endpoint, tokenFile)
  try {
    await Promise.all([first.start(), second.start()])
    assert.deepEqual(await Promise.all([first.call('slow', {}), first.call('fast', {})]), ['slow', 'fast'])
    await first.close()
    assert.equal(await second.call('still-connected', {}), 'still-connected')
    const unavailable = new Promise(resolve => second.onUnavailable(resolve))
    const pending = assert.rejects(second.call('hold', {}), {code: 'CODEX_SHARED_DISCONNECTED'})
    for (const socket of server.clients) socket.terminate()
    await pending
    assert.equal(await unavailable, 'CODEX_SHARED_DISCONNECTED')
    await second.start()
    assert.equal(await second.call('reconnected', {}), 'reconnected')
  } finally { await Promise.all([first.close(), second.close()]) }
  await writeFile(tokenFile, 'invalid-token')
  const rejected = new SharedCodexAppServerClient(endpoint, tokenFile)
  try { await assert.rejects(rejected.start(), {code: 'CODEX_SHARED_CONNECT_FAILED'}) } finally { await rejected.close() }
})

test('Host rejects non-loopback URLs and missing or relative token paths', async () => {
  for (const endpoint of ['ws://host.example', 'ws://localhost.example', 'ws://127.example', 'ws://name@127.0.0.1', 'ws://127.0.0.1/?token=test']) {
    await assert.rejects(new SharedCodexAppServerClient(endpoint, join(tmpdir(), 'unused')).start(), {code: 'CODEX_SHARED_CONFIG'})
  }
  for (const token of ['', './token']) {
    await assert.rejects(new SharedCodexAppServerClient('ws://127.0.0.1', token).start(), {code: 'CODEX_SHARED_CONFIG'})
  }
})
