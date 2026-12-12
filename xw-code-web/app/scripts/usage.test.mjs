// Run offline with node --experimental-transform-types --test scripts/usage.test.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./ts-resolve-hooks.mjs', import.meta.url))
const { RemoteConnection } = await import('../src/lib/connection.ts')
const { mergeHarnessUsage, usageFromParts } = await import('../src/lib/usage.ts')

const snapshot = Object.freeze({
  ...usageFromParts({
    tokenUsage: { uncachedInputTokens: 10, cacheReadTokens: 90 },
    sessionStats: { turns: 2, decodeTokens: 30, decodeMs: 1000 },
    contextPressure: { pressureTokens: 100, contextWindow: 512000 },
  }),
  historyStats: { steps: 3, breakdown: { messagesTokens: 90 } },
})

test('a DSH context chunk keeps the loaded session totals, window and history', () => {
  const next = mergeHarnessUsage(snapshot, { contextTokens: 0 })
  const { contextPressure, ...rest } = snapshot
  assert.deepEqual(next, { ...rest, contextTokens: 0 })
  assert.deepEqual(mergeHarnessUsage(undefined, { contextTokens: 7 }), { contextTokens: 7 })
})

test('new DSH projections replace their own derived metrics, including zeros', () => {
  const empty = mergeHarnessUsage(snapshot, usageFromParts({ tokenUsage: { cacheReadTokens: 0 } }))
  assert.equal(empty.totalTokens, 0)
  assert.equal(empty.cacheHitPercent, undefined)
  assert.equal(empty.decodeTokensPerSecond, 30)
  const output = mergeHarnessUsage(empty, usageFromParts({
    tokenUsage: { outputTokens: 42 }, sessionStats: { turns: 3, decodeMs: 0 },
  }))
  assert.deepEqual(output.tokenUsage, { outputTokens: 42 })
  assert.equal(output.totalTokens, undefined)
  assert.equal(output.decodeTokensPerSecond, undefined)
  assert.equal(output.historyStats.steps, 3)
  assert.equal(output.contextTokens, 100)
  const summary = mergeHarnessUsage(snapshot, { totalTokens: 12 })
  assert.equal(summary.tokenUsage, undefined)
  assert.equal(summary.cacheHitPercent, undefined)
})

const chunk = (totalTokens, seq) => ({
  type: 'assistant/chunk', seq, time: seq, data: { chunk: { type: 'usage', usage: { totalTokens } } },
})

test('DSH polling keeps the latest live context per session, even during history loading', async () => {
  const client = new RemoteConnection({ host: {}, onEvent() {}, onState() {} })
  let historyCalls = 0
  client.alpha = {
    sessionList: async () => [],
    sessionModels: async () => ({ current: { provider: 'deepseek', model: 'deepseek-chat' }, groups: [] }),
    sessionHistory: async () => {
      historyCalls++
      return { events: [{ event: chunk(100, 1) }] }
    },
  }
  const live = (sessionId, value, seq) => client.handleFrame({
    rpcId: '', payload: { type: 'session/event', sessionId, event: chunk(value, seq) },
  })
  await client.history('a')
  assert.equal((await client.sessionUsage('a')).contextTokens, 100)
  live('a', 90, 2)
  assert.equal((await client.sessionUsage('a')).contextTokens, 90)
  assert.equal((await client.sessionUsage('b')).contextTokens, undefined)
  const loading = client.history('b', { limit: 1 })
  live('b', 120, 2)
  await loading
  assert.equal((await client.sessionUsage('b')).contextTokens, 120)
  // The new live count may match the previous one, but still supersedes the page.
  const expanded = client.history('b', { limit: 2 })
  live('b', 120, 3)
  await expanded
  live('a', 0, 3)
  assert.equal((await client.sessionUsage('a')).contextTokens, 0)
  assert.equal((await client.sessionUsage('b')).contextTokens, 120)
  assert.equal(historyCalls, 3)
})
