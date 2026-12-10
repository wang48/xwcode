import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const { observeCatalogChanges } = await import(new URL('../src/catalog-changes.mjs', import.meta.url).href)

test('journal writes and root Harness events emit coalesced backend invalidations and detach on close', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xw-catalog-'))
  let listen: ((s: { id: string; header?: {origin: string} }, event: { type: string }) => void) | undefined
  const gateway = { onSessionEvent(fn: typeof listen) { listen = fn; return () => { listen = undefined } } }
  const seen: string[] = []
  const stop = observeCatalogChanges({ codexEnabled: true, codexHome: dir, gateway, delay: 20, notify: (source: string) => seen.push(source) })
  t.after(async () => { stop(); await rm(dir, { recursive: true, force: true }) })
  await writeFile(join(dir, 'config.toml'), '')
  listen!({ id: 'child', header: { origin: 'subagent' } }, { type: 'turn/end' })
  await delay(60)
  assert.deepEqual(seen, [])
  listen!({ id: 'one' }, { type: 'turn/start' })
  listen!({ id: 'two' }, { type: 'turn/end' })
  await writeFile(join(dir, 'thread_history_1.sqlite-wal'), '')
  for (let i = 0; i < 50 && seen.length < 2; i++) await delay(20)
  assert.deepEqual(seen.sort(), ['codex', 'harness'])
  listen!({ id: 'one' }, { type: 'turn/end' })
  stop()
  assert.equal(listen, undefined)
  await writeFile(join(dir, 'session_index.jsonl'), '')
  await delay(60)
  assert.equal(seen.length, 2)
})
