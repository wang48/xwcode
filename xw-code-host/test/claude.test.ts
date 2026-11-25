import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeConfigDir, detectClaudeAdapter, discoverClaudeSessions } from '../src/agent-runtimes/claude.ts'

test('discoverClaudeSessions scans Claude Code jsonl transcripts read-only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'xw-code-host-claude-'))
  try {
    const projectDir = join(root, 'projects', '-repo-demo')
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(projectDir, 'session-a.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: 'session-a', cwd: 'D:\\repo\\demo', timestamp: '2026-11-14T10:00:00.000Z', message: { role: 'user', content: 'Hello Claude, explain the bug' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-11-14T10:01:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Sure' }] } }),
    ].join('\n'))
    // Subagent transcripts are ignored.
    await writeFile(join(projectDir, 'agent-child.jsonl'), JSON.stringify({ type: 'user', message: { content: 'child' } }))
    const sessions = await discoverClaudeSessions({ configDir: root, limit: 10 })
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0]?.sessionId, 'session-a')
    assert.equal(sessions[0]?.cwd, 'D:\\repo\\demo')
    assert.match(sessions[0]?.title ?? '', /Hello Claude/u)
    assert.equal(sessions[0]?.source, 'local-scan')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('claudeConfigDir honours CLAUDE_CONFIG_DIR and detectClaudeAdapter reports a local install plan', () => {
  assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: '/tmp/claude', USERPROFILE: 'C:\\Users\\x' }), '/tmp/claude')
  const adapter = detectClaudeAdapter({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' })
  assert.equal(typeof adapter.installed, 'boolean')
  assert.match(adapter.install.args.join(' '), /@agentclientprotocol\/claude-agent-acp/u)
})
