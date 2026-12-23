// Opt-in native transcript check. Requires an installed Claude Code with --bare.
// No ACP or desktop GUI is simulated here. Only the model endpoint is local.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { resolveClaudeExecutable } from '../src/claude-runtime.cjs'
import { claudeTranscriptVersion, hasClaudeWriter } from '../src/claude-native-session.cjs'
import { createDshModel } from './plugin-chat.mjs'

const binary = resolveClaudeExecutable()
assert.ok(binary, 'Install Claude Code to run this native check')
const root = await realpath(await mkdtemp(join(tmpdir(), 'xw-cli-check-')))
const cwd = join(root, 'test project')
const env = {
  HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
  APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
  CLAUDE_CONFIG_DIR: join(root, 'profile'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  ANTHROPIC_API_KEY: 'local-fixture-only',
}
for (const name of ['PATH', 'SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATHEXT']) {
  if (process.env[name]) env[name] = process.env[name]
}
const run = promisify(execFile)
const requests = []
const model = createDshModel(messages => requests.push(messages))
async function cli(...args) {
  const { stdout } = await run(binary, args, { cwd, env, timeout: 30000, windowsHide: true })
  return stdout.trim()
}

try {
  await mkdir(cwd)
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + model.address().port
  assert.match(await cli('--help'), /^\s*--bare\s/m, 'This test requires --bare to isolate the CLI from local credentials')
  const version = await cli('--version')
  const id = randomUUID()
  const turns = ['fixture-first-' + id, 'fixture-resumed-' + id]
  let previous
  for (const [i, text] of turns.entries()) {
    const start = requests.length
    const result = JSON.parse(await cli('--bare', '--print', '--output-format', 'json', '--setting-sources', '',
      '--strict-mcp-config', '--tools', '', '--system-prompt', 'Return the fixture response.',
      i ? '--resume' : '--session-id', id, text))
    assert.equal(result.session_id, id)
    assert.equal(result.result, 'REMOTE_DSH_OK')
    const input = requests.slice(start).find(messages => messages.some(row => JSON.stringify(row.content).includes(text)))
    assert.ok(input, 'The loopback model did not receive the test turn')
    const messages = input.filter(row => row.role === 'user').map(row => JSON.stringify(row.content))
    assert.deepEqual(messages.flatMap(body => body.match(/fixture-(?:first|resumed)-[\da-f-]+/g) ?? []), turns.slice(0, i + 1))
    if (i) assert.ok(input.some(row => row.role === 'assistant' && JSON.stringify(row.content).includes('REMOTE_DSH_OK')))
    const current = await claudeTranscriptVersion(id, cwd, { env })
    assert.ok(current, 'The XW Host must recognize the original native transcript and project')
    assert.notEqual(current, previous)
    assert.equal(await claudeTranscriptVersion(id, root, { env }), false)
    assert.equal(await hasClaudeWriter(id, { env }), false)
    previous = current
  }
  console.log('PASS', version, 'resumed the original project, UUID and prior context across CLI processes')
} finally {
  model.close()
  model.closeAllConnections()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
