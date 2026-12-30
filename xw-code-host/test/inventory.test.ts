import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createHostAgentInventory, detectAgents } from '../src/agents/inventory.ts'

test('Host startup and overlapping /agents reads share two workers and later reads see new versions', async () => {
  let active = 0
  let peak = 0
  let version = '1.2.3'
  const calls: string[] = []
  const dependencies = {
    resolve: (name: string) => ({ command: name, shellShim: false, source: 'path' as const }),
    runVersion: async (command: string) => {
      calls.push(command)
      peak = Math.max(peak, ++active)
      await setImmediate()
      active--
      return { code: 0, stdout: command + ' ' + version, stderr: '', timedOut: false }
    },
  }
  const inventory = createHostAgentInventory(dependencies)
  const startup = inventory()
  assert.equal(inventory(), startup)
  await setImmediate()
  assert.equal(inventory(), startup)
  const agents = await startup
  assert.equal(peak, 2)
  assert.deepEqual(calls, ['dsh', 'codex', 'claude', 'opencode', 'agent', 'pi-acp', 'antigravity', 'hermes-agent-acp'])
  assert.deepEqual(agents.map(agent => agent.backend), ['dsh', 'codex', 'claude', 'opencode', 'cursor', 'pi', 'antigravity', 'hermes'])
  assert.ok(agents.every(agent => agent.version === '1.2.3'))
  version = '2.3.4'
  const refreshed = await inventory()
  assert.equal(calls.length, 16)
  assert.ok(refreshed.every(agent => agent.version === '2.3.4'))
  assert.equal(peak, 2)
  // Independent CLI/API scans retain their previous default.
  await detectAgents(dependencies)
  assert.equal(peak, 4)
})

test('a failed Host inventory waits for outstanding probes and can be retried', async () => {
  let failing = true
  const inventory = createHostAgentInventory({
    resolve(name) {
      if (failing && name === 'dsh') throw new Error('probe failed')
      return { command: name, shellShim: false, source: 'path' }
    },
    async runVersion() {
      await setImmediate()
      return { code: 0, stdout: '1.0.0', stderr: '', timedOut: false }
    },
  })
  const first = inventory()
  const rejected = assert.rejects(first, /probe failed/)
  await setImmediate()
  assert.equal(inventory(), first)
  await rejected
  failing = false
  const retried = await inventory()
  assert.equal(retried.length, 8)
  assert.ok(retried.every(agent => agent.version === '1.0.0'))
})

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
    resolve: name => (['codex', 'claude', 'opencode'].includes(name)
      ? { command: '/usr/bin/' + name, shellShim: false, source: 'path' as const } : undefined),
    runVersion: async command => {
      if (command.endsWith('/opencode')) throw new Error('private startup details for tool 1.2.3')
      if (command.endsWith('/claude')) return { code: 0, stdout: '', stderr: '2.0.0 (Claude Code)', timedOut: false }
      return { code: 1, stdout: '', stderr: 'boom', timedOut: false }
    },
  })
  const codex = statuses.find(status => status.backend === 'codex')
  assert.equal(codex?.installed, true)
  assert.equal(codex?.status, 'error')
  assert.match(codex?.reason ?? '', /Could not parse a version/u)
  assert.doesNotMatch(codex?.reason ?? '', /boom/u)
  assert.equal(statuses.find(item => item.backend === 'claude')?.version, '2.0.0')
  const opencode = statuses.find(item => item.backend === 'opencode')
  assert.equal(opencode?.status, 'error')
  assert.equal(opencode?.version, undefined)
  assert.doesNotMatch(JSON.stringify(statuses), /private startup details/u)
})
