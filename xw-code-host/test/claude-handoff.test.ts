import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

test('Claude release is scoped to the authenticated idle owner and waits for calls, turns and approvals', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xw-claude-handoff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const entry = join(dir, 'gateway.cjs')
  await build({
    entryPoints: [resolve(import.meta.dirname, '../src/claude-gateway.mjs')], bundle: true,
    outfile: entry, platform: 'node', format: 'cjs',
    banner: { js: "const bundleUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { 'import.meta.url': 'bundleUrl' },
    alias: { '@dsh-remote/protocol': resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor/protocol/index.ts') },
  })
  const { AcpRemoteGateway } = (await import(pathToFileURL(entry).href)).default
  await t.test('a Claude prompt finishing after peer disconnect emits a content-free completion', async () => {
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [] }, { info() {}, warn() {} })
    const ids: string[] = []
    gateway.reportTask = (backend: string, id: string, kind: string, key: string) => {
      assert.deepEqual([backend, id, kind], ['claude', 'one', 'completed'])
      ids.push(key)
    }
    for (const stopReason of ['end_turn', 'cancelled', 'end_turn']) {
      const client = { call: async () => ({ stopReason }) }
      const task = { backend: 'claude', client }
      gateway.promptsInProgress.set('one', task)
      gateway.backendInstances.set('claude', { client })
      await gateway.runPromptInBackground('one', { prompt: 'private' }, task)
    }
    assert.equal(new Set(ids).size, 2)
    assert.equal(ids.length, 2)
  })
  const gateway = new AcpRemoteGateway({ enabled: true, backends: [] })
  const id = 'one-conversation'
  let openStream = false
  gateway.peers.set('owner', { hasStreamFor: () => openStream })
  gateway.peers.set('another', { hasStreamFor: () => false })
  gateway.sessionOwners.set(id, 'owner')
  gateway.sessionBackends.set(id, 'claude')
  gateway.sessionPermissions.set(id, 'workspace-write')
  const release = (peer: string) => gateway.call(peer, { method: 'xw/releaseClaudeInput', params: { sessionId: id } })
  await assert.rejects(release('unconnected'))
  await release('another')
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  openStream = true
  await release('owner')
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  openStream = false
  gateway.activeCalls.set(id, 1)
  gateway.promptsInProgress.set(id, {})
  gateway.approvals.set('pending-handle', { sessionId: id })
  await release('owner')
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  gateway.activeCalls.delete(id)
  gateway.releaseIfIdle(id)
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  gateway.promptsInProgress.delete(id)
  gateway.releaseIfIdle(id)
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  gateway.approvals.clear()
  gateway.releaseIfIdle(id)
  assert.equal(gateway.sessionOwners.has(id), false)
  assert.equal(gateway.sessionPermissions.has(id), false)
  gateway.assertStreamable('another', id)
  await release('owner')
  assert.equal(gateway.sessionOwners.get(id), 'another')
  gateway.sessionBackends.set(id, 'hermes')
  await release('another')
  assert.equal(gateway.sessionOwners.get(id), 'another')
})
