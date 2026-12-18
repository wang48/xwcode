import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { StdioCodexAppServerClient } = await import(new URL('../src/codex-stdio-client.mjs', import.meta.url).href)
const { loadClaude } = await import(new URL('./codex-stdio-memory.mjs', import.meta.url).href)
const { ClaudeAcpClient } = await loadClaude()

function mockPipe() {
  const stdout = new EventEmitter()
  const stdin = { writable:true, write: (line: string) => {
    const {id} = JSON.parse(line)
    if (id !== undefined) stdout.emit('data', Buffer.from(JSON.stringify({id, result:{}}) + '\n'))
  } }
  const child = new EventEmitter()
  return Object.assign(child, {stdin, stdout, stderr:new EventEmitter(), exitCode:null, kill() { child.emit('exit', 0) }})
}

test('bundled Codex and Claude reuse pipe buffers and retain conversion of other inputs', async () => {
  const { codexUsageLimitPlugin } = await import(new URL('../scripts/codex-usage-limit-plugin.mjs', import.meta.url).href)
  const vendor = new URL('../../xw-code-web/app/src/vendor/', import.meta.url)
  const bundle = await build({
    entryPoints:[fileURLToPath(new URL('../src/codex-stdio-client.mjs', import.meta.url))],
    format:'esm', platform:'node', bundle:true, write:false, plugins:[codexUsageLimitPlugin],
    alias:{
      '@dsh-remote/client-core': fileURLToPath(new URL('client-core/codex-client.ts', vendor)),
      '@dsh-remote/protocol': fileURLToPath(new URL('protocol/index.ts', vendor)),
    },
  })
  const codex = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'))
  for (const Client of [codex.StdioCodexAppServerClient, ClaudeAcpClient]) {
    const child = mockPipe()
    const client = new Client('mock', undefined, () => child)
    await client.start()
    const events: unknown[] = []
    client.onInbound((event: unknown) => events.push(event))
    const consume = client.consumeStdout.bind(client)
    const chunks: Buffer[] = []
    client.consumeStdout = (chunk: Buffer) => { chunks.push(chunk); consume(chunk) }
    const prefix = Buffer.from('{"method":"status","params":"运行🍀')
    const first = prefix.subarray(0, -1)
    const second = Uint8Array.from(prefix.subarray(-1))
    child.stdout.emit('data', first)
    first.fill(0)
    child.stdout.emit('data', second)
    child.stdout.emit('data', '"}\n')
    assert.equal(chunks[0], first)
    assert.deepEqual(chunks.slice(1), [Buffer.from(second), Buffer.from('"}\n')])
    assert.deepEqual(events, [{kind:'notification', method:'status', params:'运行🍀'}])
    await client.close()
  }
})

test('stdio transforms reject missing or ambiguous upstream pipe reads', async () => {
  const { reuseStdoutBuffers } = await import(new URL('../scripts/acp-stdio-plugin.mjs', import.meta.url).href)
  const read = 'this.consumeStdout(Buffer.from(chunk))'
  for (const [backend, path] of [['Codex', 'codex/app-server.js'], ['ACP', 'acp/adapters/cursor-process.js']] as const) {
    const source = readFileSync(new URL('../vendor/ds-harness-remote/dist/' + path, import.meta.url), 'utf8')
    for (const changed of [source.replace(read, 'changed'), source + read]) {
      assert.throws(() => reuseStdoutBuffers(changed, backend), new RegExp('Recheck ' + backend + ' stdio'))
    }
  }
})

test('private Codex stdio preserves fragmented UTF-8 and dispatches each notification and reply once', async () => {
  const client = new StdioCodexAppServerClient()
  const events: unknown[] = []
  client.onInbound((value: unknown) => events.push(value))
  client.write = () => {}
  const first = client.request('thread/read', {}, 1000)
  const second = client.request('model/list', {}, 1000)
  const data = Buffer.from('\n{"method":"status","params":"运行🍀"}\r\n{"id":2,"result":"模型"}\n')
  for (let i = 0; i < data.length; i++) client.consumeStdout(data.subarray(i, i + 1))
  client.consumeStdout(Buffer.from('{"id":3,"method":"approval"}\n\n{"id":1,"result":"历'))
  client.consumeStdout(Buffer.from('史"}\n'))
  assert.deepEqual(await Promise.all([first, second]), ['历史', '模型'])
  assert.deepEqual(events, [
    {kind:'notification', method:'status', params:'运行🍀'},
    {kind:'request', id:3, method:'approval', params:{}},
  ])
  await client.close()
})

test('large Codex frames do not leave a view into the last response buffer', () => {
  const client = new StdioCodexAppServerClient()
  let length = 0
  client.onInbound(({params}: {params: string}) => { length = params.length })
  client.consumeStdout(Buffer.from('{"method":"chunk","params":"'))
  const chunk = Buffer.alloc(64 * 1024, 97)
  for (let i = 0; i < 64; i++) client.consumeStdout(chunk)
  client.consumeStdout(Buffer.from('"}\n'))
  assert.equal(length, 4 * 1024 * 1024)
  assert.equal(client.stdoutBuffer.buffer.byteLength, 0)
})

test('retained Codex and Claude clients release interrupted frames on exit or close', () => {
  const probe = fileURLToPath(new URL('./codex-stdio-memory.mjs', import.meta.url))
  execFileSync(process.execPath, ['--expose-gc', probe, '8', 'interrupted'])
})

test('pinned Claude live and history clients decode fragmented UTF-8, large notifications and classified errors', async () => {
  const live = new ClaudeAcpClient()
  for (const client of [live, live.makeClient()]) {
    const events: number[] = []
    client.onInbound(({params}: {params: string}) => events.push(params.length))
    client.write = () => {}
    const first = client.request('session/list', {}, 1000)
    for (const byte of Buffer.from('\n{"id":1,"result":"消息🍀"}\r\n')) client.consumeStdout(Buffer.from([byte]))
    assert.equal(await first, '消息🍀')
    const second = client.request('session/load', {}, 1000)
    client.consumeStdout(Buffer.from('{"method":"session/update","params":"'))
    const block = Buffer.alloc(64 * 1024, 97)
    for (let i = 0; i < 64; i++) client.consumeStdout(block)
    client.consumeStdout(Buffer.from('"}\n{"id":2,"error":{"message":"rate limit"}}\n'))
    await assert.rejects(second, {code:'CLAUDE_USAGE_LIMIT', message:'Cursor ACP rejected the request.'})
    assert.deepEqual(events, [4 * 1024 * 1024])
    assert.equal(client.stdoutBuffer.buffer.byteLength, 0)
    await client.close()
  }
})

test('pinned Claude restarts cleanly after interrupted UTF-8, ignores stale streams and stops on bad frames', async () => {
  const client = new ClaudeAcpClient('mock', undefined, mockPipe)
  const failures: string[] = []
  client.onUnavailable((code: string) => failures.push(code))
  client.onInbound(() => assert.fail('unexpected notification after failure'))
  await client.start()
  const previous = client.process
  previous.stdout.emit('data', Buffer.from('{"method":"🍀').subarray(0, -1))
  previous.emit('exit', 1)
  await client.start()
  previous.stdout.emit('data', Buffer.from('stale\n'))
  assert.ok(client.isReady())
  client.process.stdout.emit('data', Buffer.from('bad\n{"method":"ignored"}\n'))
  await client.start()
  client.consumeStdout(Buffer.from('{'))
  // Exercise the pinned 288 MiB limit without allocating an oversized frame.
  client.consumeStdout({length:288 * 1024 * 1024, indexOf:() => -1})
  assert.deepEqual(failures, ['CURSOR_ACP_EXITED', 'CURSOR_INVALID_RESPONSE', 'CURSOR_RESPONSE_TOO_LARGE'])
  await client.close()
})

test('ACP transform requires the pinned dispatcher and line limit', async () => {
  const { wrapAcpStdio } = await import(new URL('../scripts/acp-stdio-plugin.mjs', import.meta.url).href)
  const source = readFileSync(new URL('../vendor/ds-harness-remote/dist/acp/adapters/cursor-process.js', import.meta.url), 'utf8')
  for (const marker of ['this.handleLine(line)', '288 * 1024 * 1024', 'notifyUnavailable(code) {']) {
    assert.throws(() => wrapAcpStdio(source.replace(marker, 'changed')), /Recheck ACP stdio/)
  }
})

test('Codex stdio bounds each line by bytes, resets at LF, and fails closed on malformed JSON', () => {
  const frame = '{"method":"消息"}'
  for (const [input, code] of [
    ['{"method":"消息🍀"}', 'CODEX_RESPONSE_TOO_LARGE'],
    ['{"method":}', 'CODEX_INVALID_RESPONSE'],
  ] as const) {
    const client = new StdioCodexAppServerClient(undefined, undefined, undefined, Buffer.byteLength(frame))
    const failures: string[] = []
    let events = 0
    client.onUnavailable((value: string) => failures.push(value))
    client.onInbound(() => { events++ })
    client.consumeStdout(Buffer.from(frame + '\n' + frame + '\n' + input.slice(0, 3)))
    client.consumeStdout(Buffer.from(input.slice(3) + '\n' + frame + '\n'))
    assert.equal(events, 2)
    assert.deepEqual(failures, [code])
  }
})
