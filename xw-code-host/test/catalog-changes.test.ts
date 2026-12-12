import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const { observeCatalogChanges } = await import(new URL('../src/catalog-changes.mjs', import.meta.url).href)
const { observeDshCatalogTitles, withDshCatalogTitles } = await import(new URL('../src/dsh-catalog-titles.mjs', import.meta.url).href)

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
  listen!({ id: 'renamed' }, { type: 'session/title' })
  for (let i = 0; i < 50 && seen.length < 3; i++) await delay(20)
  assert.deepEqual(seen, ['codex', 'harness', 'harness'])
  listen!({ id: 'one' }, { type: 'turn/end' })
  stop()
  assert.equal(listen, undefined)
  await writeFile(join(dir, 'session_index.jsonl'), '')
  await delay(60)
  assert.equal(seen.length, 3)
})

test('an independent DSH writer updates only titles on authorized cold rows for the same log', async t => {
  const home = await mkdtemp(join(tmpdir(), 'xw-dsh-titles-'))
  const directory = join(home, 'storages', 'session_projcache', 'sessions')
  await mkdir(directory, {recursive:true})
  let changes = 0
  const reads: string[] = []
  const identity = {formatVersion:2, createdAt:4, cwd:'/demo', isSeeded:false}
  const gateway = { externalTitles:new Map(), sessionHeader:async (id: string) => {
    reads.push(id)
    return {id, createdAt:id === 'reused' ? 3 : 4, version:2, cwd:'/demo'}
  }}
  const stop = observeCatalogChanges({codexEnabled:false, gateway, dshHome:home, delay:10, notify:() => { changes++ }})
  t.after(async () => { stop(); await rm(home, {recursive:true, force:true}) })
  async function checkpoint(id: string, title: string, seq: number) {
    const content = {version:7, record:{identity, rows:{title:{ver:1, val:title, seq}}}}
    await writeFile(join(directory,id + '.tmp'), JSON.stringify(content))
    await rename(join(directory,id + '.tmp'), join(directory,id + '.json'))
  }
  for (const id of ['cold','reused','hidden','live']) await checkpoint(id, 'New title', 12)
  for (let i = 0; i < 100 && (!changes || gateway.externalTitles.size < 4); i++) await delay(10)
  assert.equal(gateway.externalTitles.size, 4)
  assert.ok(changes > 0)
  const result = {ok:true, value:{items:[
    {sessionId:'cold', cwd:'/demo', projections:{kind:'cached', asOfSeq:2, values:{other:'retained'}}}, {sessionId:'reused', cwd:'/demo'},
    {sessionId:'live', cwd:'/demo', projections:{kind:'sequenced', asOfSeq:9, values:{title:'Live title'}}},
  ]}}
  const returned = await withDshCatalogTitles(result, gateway)
  assert.deepEqual(returned.value.items.map((s: any) => s.projections?.values.title), ['New title',undefined,'Live title'])
  assert.equal(returned.value.items[0].projections.asOfSeq, 2)
  assert.equal(returned.value.items[0].projections.values.xwTitleAsOfSeq, 12)
  assert.equal(returned.value.items[0].projections.values.other, 'retained')
  assert.deepEqual(reads, ['cold','reused'])
  await delay(30)
  const before = changes
  await checkpoint('cold', 'New title', 15)
  for (let i = 0; i < 100 && gateway.externalTitles.get('cold').seq !== 15; i++) await delay(10)
  await delay(30)
  assert.equal(changes, before)
  assert.equal(gateway.externalTitles.get('cold').seq,15)
  await checkpoint('cold', 'Renamed again', 17)
  for (let i = 0; i < 100 && changes === before; i++) await delay(10)
  assert.ok(changes > before)
  assert.equal((await withDshCatalogTitles(result, gateway)).value.items[0].projections.values.title, 'Renamed again')
})

test('cold title checks are bounded and use the latest checkpoints after concurrent edits', async t => {
  const items = Array.from({length:12}, (_, n) => ({sessionId:String(n), cwd:'/demo'}))
  const identity = {formatVersion:2, createdAt:4, cwd:'/demo'}
  const titles = new Map(items.map(({sessionId:id}) => [id, {identity, seq:1, title:'Title ' + id}]))
  let active = 0
  let peak = 0
  const gateway = { externalTitles:titles, sessionHeader:async (id: string) => {
    peak = Math.max(peak, ++active)
    await delay(5)
    active--
    if (id === '11') {
      titles.set('0', {identity, seq:2, title:'Renamed'})
      titles.delete('1')
    }
    if (id === '2') throw new Error('header unavailable')
    return {id, createdAt:4, version:2, cwd:'/demo'}
  }}
  const start = performance.now()
  const returned = await withDshCatalogTitles({ok:true, value:{items}}, gateway)
  t.diagnostic(`12 cold titles: ${Math.round(performance.now()-start)} ms, peak checks: ${peak}`)
  assert.deepEqual(returned.value.items.map((row: any) => row.projections?.values.title),
    ['Renamed', undefined, undefined, ...items.slice(3).map(row => 'Title ' + row.sessionId)])
  assert.equal(peak, 4)
})

test('first native checkpoint is discovered when the storage directory appears after Host startup', async t => {
  const home = await mkdtemp(join(tmpdir(), 'xw-dsh-new-profile-'))
  const directory = join(home, 'sessions')
  const titles = new Map()
  const stop = observeDshCatalogTitles(directory, titles, () => {}, 20)
  t.after(async () => { stop(); await rm(home, {recursive:true, force:true}) })
  await mkdir(directory)
  await writeFile(join(directory, 'first.json'), JSON.stringify({version:7, record:{
    identity:{formatVersion:6, createdAt:1}, rows:{title:{ver:1, seq:6, val:'First native title'}},
  }}))
  for (let i = 0; i < 100 && !titles.has('first'); i++) await delay(10)
  assert.equal(titles.get('first')?.title, 'First native title')
})
