import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatCommand, manageAgent } from '../src/agents/manage.ts'

test('manageAgent dry-run returns the official command without spawning', async () => {
  const result = await manageAgent('codex', 'install', { dryRun: true, platform: 'linux' })
  assert.equal(result.dryRun, true)
  assert.match(formatCommand(result.plan), /npm install -g @openai\/codex/u)
})

test('manageAgent refuses to execute without explicit confirmation', async () => {
  await assert.rejects(manageAgent('codex', 'install', { platform: 'linux' }), /without explicit confirmation/u)
})

test('manageAgent rejects unknown agents', async () => {
  await assert.rejects(manageAgent('unknown', 'install', { dryRun: true }), /Unknown agent backend/u)
})
