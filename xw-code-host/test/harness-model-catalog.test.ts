import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('DSH 0.2/0.3 model catalogs keep the same peer and require explicit selection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xw-harness-catalog-'))
  t.after(() => rm(directory, {recursive:true, force:true}))
  const root = resolve(import.meta.dirname, '..')
  const src = resolve(root, '../xw-code-web/app/src')
  await build({outdir:directory, outExtension:{'.js':'.cjs'}, format:'cjs', platform:'node', bundle:true,
    entryPoints:{bridge:join(root,'src/harness-account-bridge.mjs'), alpha:join(src,'vendor/client-core/harness-alpha-client.ts')},
    alias:{'@dsh-remote/protocol':join(src,'vendor/protocol/index.ts'),'@dsh-remote/client-core':join(src,'vendor/client-core/index.ts')},
  })
  const {HarnessRemoteBridge} = await import(pathToFileURL(join(directory,'bridge.cjs')).href)
  const {HarnessAlphaClient} = await import(pathToFileURL(join(directory,'alpha.cjs')).href)
  const current = {provider:'deepseek-official', model:'deepseek-flash'}
  const stale = {provider:'deepseek', model:current.model}
  const group = {id:current.provider, name:'DeepSeek API', models:[{id:current.model, name:'Flash'}]}
  const peer = new AbortController()
  let defaultModel = current
  let errorCode = ''
  const calls: string[] = []
  const gateway = {peer:{signal:peer.signal}, async dispatch(endpoint: string, payload: unknown, signal: AbortSignal) {
    calls.push(endpoint)
    assert.ok(signal instanceof AbortSignal)
    if (endpoint === 'session/selectModel') {
      assert.deepEqual(payload, {args:{request:{sessionId:'old', ...current}}})
      return {ok:true, value:{selected:current}}
    }
    assert.deepEqual(payload, {args:{}})
    if (endpoint === 'session/modelCatalog') {
      if (errorCode) return {ok:false,error:{code:errorCode,message:'unavailable',details:{}}}
      return {ok:true, value:{default:defaultModel, groups:[group]}}
    }
    assert.equal(endpoint, 'models/catalog')
    return {ok:true, value:{default:defaultModel, routableProviders:[current.provider],
      groups:[group, {...group, id:stale.provider}], failures:[]}}
  }}
  const bridge = new HarnessRemoteBridge(gateway, assert.fail, {debug(){}}, '0.3.0-rc.2')
  const client = new HarnessAlphaClient({async rpc(method: string, input: {endpoint:string}) {
    assert.equal(method, 'harness.remote.call')
    assert.notEqual(input.endpoint, 'models/catalog')
    return bridge.call(input)
  }})
  const fresh = {current, usesDefault:true, routable:true, groups:[group], failures:[]}
  assert.deepEqual(await client.sessionModels('new'), fresh)
  assert.deepEqual(calls.splice(0), ['session/modelCatalog'])
  defaultModel = stale
  assert.equal((await client.sessionModels('old')).routable, false)
  assert.deepEqual(calls.splice(0), ['session/modelCatalog'])
  errorCode = 'gateway/invocation-unavailable'
  defaultModel = current
  assert.deepEqual(await client.sessionModels('new'), fresh)
  assert.deepEqual(calls.splice(0), ['session/modelCatalog','models/catalog'])
  defaultModel = stale
  assert.deepEqual(await client.sessionModels('old'), {...fresh, current:stale, routable:false})
  assert.deepEqual(calls.splice(0), ['session/modelCatalog','models/catalog'])
  assert.deepEqual(await client.sessionSelectModel('old', current), current)
  assert.deepEqual(await client.sessionModels('old'), {...fresh, usesDefault:false})
  assert.deepEqual(calls.splice(0), ['session/selectModel','session/modelCatalog','models/catalog'])
  const input = {endpoint:'session/modelCatalog', payload:{args:{}}}
  await assert.rejects(bridge.call({...input, endpoint:'models/catalog'}), {code:'METHOD_NOT_ALLOWED'})
  await assert.rejects(bridge.call({...input, payload:{args:{override:true}}}), {code:'INVALID_MESSAGE'})
  errorCode = 'PERMISSION_DENIED'
  assert.equal((await bridge.call(input)).error.code, errorCode)
  assert.deepEqual(calls, ['session/modelCatalog'])
})
