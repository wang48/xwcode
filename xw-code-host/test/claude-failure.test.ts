import test from 'node:test'
import assert from 'node:assert/strict'
const { classifyClaudeFailure } = await import(new URL('../src/claude-failure.mjs', import.meta.url).href)

test('Claude ACP classifies provider errors without forwarding raw error details', () => {
  assert.equal(classifyClaudeFailure({ message: 'Internal error', data: { detail: 'Request timed out' } }), 'CLAUDE_UPSTREAM_TIMEOUT')
  assert.equal(classifyClaudeFailure({ code: -32000, message: 'Authentication required' }), 'CLAUDE_AUTH_REQUIRED')
  assert.equal(classifyClaudeFailure({ message: 'Rate limit exceeded (429)' }), 'CLAUDE_USAGE_LIMIT')
  assert.equal(classifyClaudeFailure({ message: 'fetch failed' }), 'CLAUDE_NETWORK_ERROR')
  assert.equal(classifyClaudeFailure({ message: 'unknown error with a private URL' }), 'CURSOR_UPSTREAM_ERROR')
})
