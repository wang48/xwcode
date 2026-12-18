// Optional benchmark: node test/codex-stdio-memory.mjs [MiB]. Each variant
// runs in a fresh Node process. No CLI, account, transcript or model is used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CodexAppServerClient } from '../vendor/ds-harness-remote/dist/codex/app-server.js'
import { StdioCodexAppServerClient } from '../src/codex-stdio-client.mjs'
import { acpStdioPlugin } from '../scripts/acp-stdio-plugin.mjs'

// Load the same pinned ACP module with and without the standalone transform.
export async function loadClaude(incremental = true) {
  const { build } = await import('esbuild')
  const entry = new URL('../vendor/ds-harness-remote/dist/acp/adapters/claude-process.js', import.meta.url)
  const result = await build({entryPoints:[fileURLToPath(entry)], bundle:true, platform:'node',
    format:'esm', write:false, plugins:incremental ? [acpStdioPlugin] : []})
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const size = Number(process.argv[2] || 16)
  assert(Number.isInteger(size) && size > 0 && size <= 64)
  const variant = process.argv[3]
  if (variant) await measure(size, variant)
  else for (const name of ['upstream', 'incremental', 'acp-upstream', 'acp-incremental']) {
    execFileSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), String(size), name], {stdio:'inherit'})
  }
}

async function checkInterrupted(Client, size, exitCode) {
  const heap = () => { global.gc(); return process.memoryUsage().heapUsed }
  const block = Buffer.alloc(64 * 1024, 97)
  for (const event of ['exit', 'close']) {
    const client = new Client()
    const base = heap()
    client.consumeStdout(Buffer.from('{"id":1,"result":"'))
    for (let i = 0; i < size * 16; i++) client.consumeStdout(block)
    const partial = heap()
    if (event === 'exit') client.notifyUnavailable(exitCode)
    else await client.close()
    const after = heap()
    // Test live bytes with the client still reachable. RSS can stay high after GC.
    assert.equal(client.closed, event === 'close')
    assert.ok(partial - base > size * 1024 * 1024 / 2, 'fixture did not retain a partial line')
    assert.ok(after - base < size * 1024 * 1024 / 2, event + ' retained the partial line')
  }
}

async function measure(size, variant) {
  if (variant === 'interrupted') {
    await checkInterrupted(StdioCodexAppServerClient, size, 'CODEX_APP_SERVER_EXITED')
    return checkInterrupted((await loadClaude()).ClaudeAcpClient, size, 'CURSOR_ACP_EXITED')
  }
  const Client = variant.startsWith('acp-') ? (await loadClaude(variant === 'acp-incremental')).ClaudeAcpClient
    : variant === 'upstream' ? CodexAppServerClient : StdioCodexAppServerClient
  const client = new Client()
  const block = Buffer.alloc(64 * 1024, 97)
  const mib = bytes => Math.round(bytes / (1024 * 1024) * 10) / 10
  let length
  client.onInbound(({params}) => { length = params.text.length })
  global.gc()
  const base = process.memoryUsage().rss
  const start = performance.now()
  client.consumeStdout(Buffer.from('{"method":"test","params":{"text":"'))
  for (let i = 0; i < size * 16; i++) client.consumeStdout(Buffer.from(block))
  client.consumeStdout(Buffer.from('"}}\n'))
  const elapsed = performance.now() - start
  assert.equal(length, size * 1024 * 1024)
  global.gc()
  console.log(JSON.stringify({variant, sizeMiB:size, elapsedMs:Math.round(elapsed),
    initialRssMiB:mib(base), peakRssMiB:mib(process.resourceUsage().maxRSS * 1024),
    retainedFrameMiB:mib(client.stdoutBuffer.buffer.byteLength)}))
}
