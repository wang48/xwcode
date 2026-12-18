import { readFileSync } from 'node:fs'

// Both stdio decoders consume pipe buffers synchronously without retaining
// views. Keep the pinned conversion for strings and other typed arrays.
export function reuseStdoutBuffers(source, backend) {
  const read = 'this.consumeStdout(Buffer.from(chunk))'
  if (source.split(read).length !== 2 || !source.includes('consumeStdout(chunk) {')) {
    throw new Error(`Recheck ${backend} stdio for the new Host version: ${read}`)
  }
  return source.replace(read, 'this.consumeStdout(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))')
}

// Claude's live and temporary history clients both use CursorAcpClient.
// Wrap that export once, leaving the pinned RPC dispatcher and lifecycle intact.
export function wrapAcpStdio(source) {
  const client = 'export class CursorAcpClient {'
  const original = "new CursorAcpError('CURSOR_UPSTREAM_ERROR', safeUpstreamError(value.error))"
  const oversized = "'CURSOR_RESPONSE_TOO_LARGE', new Error('Cursor ACP emitted an oversized JSONL message.')"
  for (const marker of [client, original, oversized, 'const MAX_ACP_LINE_BYTES = 288 * 1024 * 1024;',
    'async startOnce() {', 'async close() {', 'notifyUnavailable(code) {', 'this.failureNotified = false;',
    'this.handleLine(line);',
    "JSON.parse(line.toString('utf8'))", 'handleProcessFailure(code, cause) {']) {
    if (source.split(marker).length !== 2) throw new Error('Recheck ACP stdio for the new Host version: ' + marker)
  }
  const classified = "new CursorAcpError(this.options.modelBackend === 'claude' ? classifyClaudeFailure(value.error) : 'CURSOR_UPSTREAM_ERROR', safeUpstreamError(value.error))"
  return `import { classifyClaudeFailure } from '../../../../../src/claude-failure.mjs'
import { withStdioJsonLines } from '../../../../../src/stdio-jsonl.mjs'
${reuseStdoutBuffers(source, 'ACP').replace(client, 'class PinnedCursorAcpClient {').replace(original, classified)}
export class CursorAcpClient extends withStdioJsonLines(
  PinnedCursorAcpClient, 'CURSOR_RESPONSE_TOO_LARGE', 'Cursor ACP emitted an oversized JSONL message.',
) {
  constructor(...args) { super(MAX_ACP_LINE_BYTES, ...args) }
}`
}

export const acpStdioPlugin = {
  name: 'acp-stdio',
  setup(api) {
    api.onLoad({ filter: /[\\/]acp[\\/]adapters[\\/]cursor-process\.js$/ }, ({path}) => ({
      contents: wrapAcpStdio(readFileSync(path, 'utf8')),
    }))
  },
}
