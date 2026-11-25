import assert from 'node:assert/strict'
import { test } from 'node:test'
import { detectAgents } from '../src/agents/inventory.ts'

test('detectAgents reports installed/missing/outdated agents with versions', async () => {
  const versions: Record<string, string> = {
    codex: 'codex-cli 0.106.0',
    claude: '2.1.170 (Claude Code)',
  }
  const present = new Set(['codex', 'claude'])
  const statuses = await detectAgents({
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    resolve: name => (present.has(name)
      ? { command: `/usr/bin/${name}`, shellShim: false, source: 'path' as const }
      : undefined),
    runVersion: async command => ({
      code: 0,
      stdout: versions[command.split('/').at(-1)!] ?? '',
      stderr: '',
      timedOut: false,
    }),
    includeLatest: true,
    fetchLatest: async npmPackage => (npmPackage === '@openai/codex' ? '0.107.0' : undefined),
  })
  const byBackend = new Map(statuses.map(status => [status.backend, status]))
  assert.equal(byBackend.get('codex')?.installed, true)
  assert.equal(byBackend.get('codex')?.version, '0.106.0')
  assert.equal(byBackend.get('codex')?.status, 'outdated')
  assert.equal(byBackend.get('codex')?.latest, '0.107.0')
  assert.equal(byBackend.get('claude')?.version, '2.1.170')
  assert.equal(byBackend.get('opencode')?.status, 'missing')
  assert.match(byBackend.get('opencode')?.reason ?? '', /No opencode/u)
})

test('detectAgents reports a broken version command without failing the run', async () => {
  const statuses = await detectAgents({
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    resolve: name => (name === 'codex' ? { command: '/usr/bin/codex', shellShim: false, source: 'path' as const } : undefined),
    runVersion: async () => ({ code: 1, stdout: '', stderr: 'boom', timedOut: false }),
  })
  const codex = statuses.find(status => status.backend === 'codex')
  assert.equal(codex?.installed, true)
  assert.equal(codex?.status, 'error')
  assert.match(codex?.reason ?? '', /Could not parse a version/u)
})
