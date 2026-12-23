import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('DSH background history is a bounded peer-scoped text read', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xw-harness-preview-'))
  t.after(() => rm(directory, {recursive:true, force:true}))
  const root = resolve(import.meta.dirname, '..')
  const src = resolve(root, '../xw-code-web/app/src')
  await build({outdir:directory, outExtension:{'.js':'.cjs'}, format:'cjs', platform:'node', bundle:true,
    entryPoints:{bridge:join(root,'src/harness-account-bridge.mjs'), alpha:join(src,'vendor/client-core/harness-alpha-client.ts'),
      fold:join(src,'lib/fold-history.ts')},
    alias:{'@dsh-remote/protocol':join(src,'vendor/protocol/index.ts'),'@dsh-remote/client-core':join(src,'vendor/client-core/index.ts')},
  })
  const {HarnessRemoteBridge} = await import(pathToFileURL(join(directory,'bridge.cjs')).href)
  const {HarnessAlphaClient} = await import(pathToFileURL(join(directory,'alpha.cjs')).href)
  const {foldHistory} = await import(pathToFileURL(join(directory,'fold.cjs')).href)
  const row = (type: string, seq: number, data: unknown) => ({type:'event',event:{type,seq,time:1000 + seq,data}})
  const blob = 'do-not-transfer'.repeat(80000)
  const frame = '<system-reminder>\nThe following information describes your current session:\n' + 'private-context '.repeat(400) + '\n</system-reminder>'
  const page = {records:[
    row('user/message', 1, {message:{id:'user-id',content:[{type:'text',text:'Question'}, {type:'image',data:blob}]}}),
    row('user/message', 2, {source:{kind:'subagent-settled'}, message:{content:'private notice'}}),
    row('tool/result', 3, {result:blob}),
    row('assistant/message', 4, {turn:2, step:1, message:{phase:'final_answer', content:[
      {type:'reasoning',text:blob}, {type:'text',text:'Answer'}, {type:'tool-call',input:blob},
    ]}}),
  ], projections:{pendingApproval:blob}}
  const controller = new AbortController()
  const requests: string[] = []
  let nativeCalls = 0
  let fail = false
  let revoke = false
  const gateway = {peer:{signal:controller.signal}, async dispatch(endpoint: string, payload: unknown, signal: AbortSignal) {
    assert.equal(endpoint, 'session/page')
    assert.deepEqual(payload, {args:{request:{address:{kind:'session',sessionId:'target'},maxMessages:16}}})
    assert.ok(signal instanceof AbortSignal)
    nativeCalls++
    if (revoke) controller.abort()
    return fail ? {ok:false,error:{code:'ACCESS_DENIED',message:'private diagnostic'}} : {ok:true,value:page}
  }}
  const bridge = new HarnessRemoteBridge(gateway, assert.fail, {debug(){}}, '0.2.2')
  const responseBytes: number[] = []
  const client = new HarnessAlphaClient({async rpc(method: string, input: {endpoint:string}) {
    assert.equal(method, 'harness.remote.call')
    requests.push(input.endpoint)
    const response = await bridge.call(input)
    responseBytes.push(Buffer.byteLength(JSON.stringify(response)))
    return response
  }})
  const signal = new AbortController().signal
  const previousFollow = {tag:'kept'}
  client.sessionFollow = previousFollow
  const entries = await client.sessionPreview('target', 16, signal)
  assert.deepEqual(requests, ['xw/sessionTextPreview'])
  assert.equal(client.sessionFollow, previousFollow)
  assert.equal(nativeCalls, 1)
  const rows = foldHistory(entries, 'target')
  assert.deepEqual(rows.map((r: any) => [r.id,r.role,r.text]), [['user-id','user','Question'],['target:e4','assistant','Answer']])
  assert.equal(rows[1].turn, 2)
  assert.equal(rows[1].assistantPhase, 'final_answer')
  assert.doesNotMatch(JSON.stringify(entries), /do-not-transfer|private notice|pendingApproval/)
  page.records.push(
    row('user/message', 5, {source:{kind:'skill-catalog'}, message:{content:'generated skills'}}),
    row('user/message', 6, {message:{source:{kind:'plugin', plugin:'time-context'},content:'generated clock'}}),
    row('user/message', 7, {content:frame}),
    row('user/message', 8, {content:[{type:'text',text:frame},{type:'text',text:'@sample Review this file'}]}),
    row('user/message', 9, {message:{source:{kind:'user'},content:frame}}),
    row('assistant/message', 10, {content:frame}),
    row('user/message', 11, {source:{kind:'ptc-mode'}, content:'fresh PTC environment'}),
  )
  const preview = await bridge.call({endpoint:'xw/sessionTextPreview',payload:{args:{sessionId:'target',maxMessages:16}}})
  const extra = preview.value.records.filter((row: any) => row.event.seq >= 5)
  assert.deepEqual(extra.map((row: any) => row.event.seq), [8,9,10])
  assert.equal(extra[0].event.data.content, '@sample Review this file')
  assert.deepEqual(extra[1].event.data.source, {kind:'user'})
  assert.ok(extra.slice(1).every((row: any) => row.event.data.content.startsWith('<system-reminder>')))
  assert.doesNotMatch(JSON.stringify(preview), /generated skills|generated clock/)
  const full = await bridge.call({endpoint:'session/page',payload:{args:{request:{address:{kind:'session',sessionId:'target'},maxMessages:16}}}})
  assert.deepEqual(full.value, page)
  t.diagnostic(`DSH mixed native page: ${Buffer.byteLength(JSON.stringify(full))} bytes; text preview ${responseBytes[0]} bytes in one RPC`)
  for (let n = 0; n < 20; n++) page.records.push(row('assistant/message', 10+n, {content:'新'.repeat(8000)}))
  await client.sessionPreview('target', 16, signal)
  assert.ok(responseBytes.at(-1)! <= 32768)
  await assert.rejects(bridge.call({endpoint:'xw/sessionTextPreview',payload:{args:{sessionId:'target',maxMessages:80}}}), {code:'INVALID_MESSAGE'})
  fail = true
  await assert.rejects(client.sessionPreview('target', 16, signal), {code:'DSH_PREVIEW_UNAVAILABLE'})
  fail = false
  revoke = true
  await assert.rejects(client.sessionPreview('target', 16, signal), {name:'AbortError'})
  let oldCalls = 0
  const old = new HarnessAlphaClient({async rpc(_method: string, input: {endpoint:string}) {
    assert.equal(input.endpoint, 'xw/sessionTextPreview')
    oldCalls++
    throw Object.assign(new Error('Older Host'), {code:'METHOD_NOT_ALLOWED'})
  }})
  assert.deepEqual(await old.sessionPreview('target', 16, signal), [])
  assert.deepEqual(await old.sessionPreview('target', 16, signal), [])
  assert.equal(oldCalls, 1)
})
