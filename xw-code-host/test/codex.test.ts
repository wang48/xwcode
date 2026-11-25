import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectCodexProjects, projectCodexThreads } from '../src/agent-runtimes/codex.ts'

test('Codex usage reads only typed counters of the authorized rollout and follows appends', async t => {
  const { readCodexUsage } = await import(new URL('../src/codex-usage.mjs', import.meta.url).href)
  const home = await mkdtemp(join(tmpdir(), 'codex-usage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const id = '00000000-0000-4000-8000-000000000001'
  const name = 'rollout-example-' + id + '.jsonl'
  const dir = join(home, 'sessions')
  await mkdir(dir)
  const file = join(dir, name)
  const cache = new Map()
  const read = () => readCodexUsage(id, file, home, cache)
  const record = (tokens: number) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count',
    info: { total_token_usage: { total_tokens: tokens, input_tokens: 10, cached_input_tokens: 5, output_tokens: 2 },
      last_token_usage: { total_tokens: 4 }, model_context_window: 100, ignored: 'private' } } })
  await writeFile(file, JSON.stringify({ type: 'response_item', payload: { type: 'token_count' } }) + '\n')
  assert.equal(await read(), undefined)
  await appendFile(file, record(12) + '\n' + record(14).slice(0, 16))
  const usage = await read()
  assert.equal(usage.total.totalTokens, 12)
  assert.equal(usage.last.totalTokens, 4)
  assert.equal(usage.modelContextWindow, 100)
  assert.ok(!JSON.stringify(usage).includes('private'))
  assert.equal(await read(), usage)
  await appendFile(file, record(14).slice(16) + '\n')
  assert.equal((await read()).total.totalTokens, 14)
  await appendFile(file, '{"type":"event_msg","payload":{"type":"token_count","info":null}}\n')
  assert.equal((await read()).total.totalTokens, 14)
  const outside = join(home, name)
  await writeFile(outside, record(99))
  assert.equal(await readCodexUsage(id, outside, home, cache), undefined)
  assert.equal(await readCodexUsage(id.replace(/1$/, '2'), file, home, cache), undefined)
  await writeFile(file, '{}\n')
  assert.equal(await read(), undefined)
})

test('projectCodexThreads maps thread/list rows and skips invalid entries', () => {
  const threads = projectCodexThreads({
    data: [
      { id: 't1', name: 'First', cwd: '/repo', updatedAt: 1_700_000_000, status: { type: 'idle' } },
      { id: 't2', preview: 'preview text' },
      { nope: true },
    ],
    nextCursor: 'cursor',
  })
  assert.equal(threads.length, 2)
  assert.equal(threads[0]?.threadId, 't1')
  assert.equal(threads[0]?.title, 'First')
  assert.equal(threads[0]?.status, 'idle')
  assert.equal(threads[0]?.updatedAt, 1_700_000_000_000)
  assert.equal(threads[1]?.preview, 'preview text')
})

test('projectCodexProjects maps project/list roots', () => {
  const projects = projectCodexProjects({
    data: [
      { id: 'p1', name: 'Repo', roots: [{ path: '/repo' }, { path: '/repo2' }, { bad: true }] },
      { id: 'p2' },
    ],
  })
  assert.deepEqual(projects, [
    { projectId: 'p1', name: 'Repo', roots: ['/repo', '/repo2'] },
    { projectId: 'p2', roots: [] },
  ])
})
