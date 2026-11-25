import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareVersions,
  getAgentDefinition,
  installCommandFor,
  listAgentDefinitions,
  parseVersion,
  planAgentAction,
} from '../src/agents/registry.ts'

test('registry contains the required agent backends', () => {
  const backends = new Set(listAgentDefinitions().map(definition => definition.backend))
  for (const backend of ['dsh', 'codex', 'claude', 'opencode'] as const) {
    assert.equal(backends.has(backend), true, `missing ${backend}`)
  }
  assert.equal(getAgentDefinition('codex')?.binaries.includes('codex'), true)
  assert.match(getAgentDefinition('codex')?.versionPattern.source ?? '', /\\d/)
})

test('parseVersion extracts the semver from real CLI output', () => {
  assert.equal(parseVersion('codex-cli 0.106.0'), '0.106.0')
  assert.equal(parseVersion('2.1.170 (Claude Code)'), '2.1.170')
  assert.equal(parseVersion('1.1.53'), '1.1.53')
  assert.equal(parseVersion('no version here'), undefined)
})

test('compareVersions orders releases and prereleases', () => {
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1)
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('1.0.0-beta.1', '1.0.0'), -1)
})

test('install plans use official npm commands and refuse sudo', () => {
  const plan = planAgentAction('codex', 'upgrade', 'linux')
  assert.equal(plan.command.command, 'npm')
  assert.deepEqual(plan.command.args, ['install', '-g', '@openai/codex@latest'])
  assert.equal(installCommandFor(getAgentDefinition('dsh')!, 'install', 'win32'), undefined)
  const claude = planAgentAction('claude', 'install', 'win32')
  assert.match(claude.command.args.join(' '), /@anthropic-ai\/claude-code/u)
  assert.throws(() => planAgentAction('nope', 'install'), /Unknown agent backend/u)
  assert.throws(() => planAgentAction('dsh', 'install', 'linux'), /No official install command/u)
  assert.throws(() => planAgentAction('antigravity', 'install', 'linux'), /No official install command/u)
})
