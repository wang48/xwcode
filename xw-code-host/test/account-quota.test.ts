import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('authenticated quota reads use native account APIs and project only wallet and limit fields', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xw-account-quota-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const root = resolve(import.meta.dirname, '..')
  const vendor = resolve(root, '../xw-code-web/app/src/vendor')
  await build({
    absWorkingDir: root, entryPoints: ['src/codex-domain.mjs', 'src/harness-account-bridge.mjs', 'src/account-quota.mjs'],
    outdir: directory, outExtension: {'.js': '.cjs'}, bundle: true, platform: 'node', format: 'cjs',
    alias: {
      '@dsh-remote/client-core': join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol': join(vendor, 'protocol/index.ts'),
    },
  })
  const {CodexRemoteDomain} = await import(pathToFileURL(join(directory, 'codex-domain.cjs')).href)
  const domain = new CodexRemoteDomain({enabled: true}, {warn() {}, debug() {}})
  const peer = domain.createPeer({connectionId: 'phone', peerDeviceId: 'paired-device'}, async () => {})
  const quota = {method: 'account/rateLimits/read', params: {}}
  let dropPeer = false
  let rejectRead = false
  let accountType = 'chatgpt'
  const limit = {usedPercent: 0, windowDurationMins: 300, resetsAt: 1_800_000_000}
  domain.appServer = {
    isReady: () => true,
    async call(method: string, params: unknown) {
      if (method === 'account/read') {
        assert.deepEqual(params, {refreshToken: false})
        return {account: {type: accountType, email: 'private'}}
      }
      assert.equal(method, 'account/rateLimits/read')
      assert.deepEqual(params, {})
      if (dropPeer) domain.peers.delete('phone')
      if (rejectRead) throw new Error('private diagnostic')
      return {
        accountId: 'private', rateLimitUpsell: {url: 'private'},
        rateLimits: {planType: 'prolite', primary: {...limit, private: true}, credits: {hasCredits: true, unlimited: false, balance: '0.00', extra: 'private'}},
        rateLimitsByLimitId: {codex: {limitId: 'codex', secondary: {...limit, usedPercent: 100}, planType: 'private'}},
        rateLimitResetCredits: {availableCount: 0, credits: [{id: 'private'}]},
      }
    },
  }
  domain.available = true
  const notices: unknown[][] = []
  domain.onAccountQuotaChanged = (...args: unknown[]) => notices.push(args)
  await domain.handleInbound({kind: 'notification', method: 'account/rateLimits/updated', params: {rateLimits: {accountId: 'private'}}})
  await domain.handleInbound({kind: 'notification', method: 'account/updated', params: {email: 'private'}})
  assert.deepEqual(notices, [[], []], 'account-wide invalidations do not require a thread or disclose native account fields')
  assert.deepEqual(await peer.call(quota), {
    rateLimits: {limitId: null, limitName: null, planType: 'prolite', primary: limit, secondary: null, credits: {hasCredits: true, unlimited: false, balance: '0.00'}},
    rateLimitsByLimitId: {codex: {limitId: 'codex', limitName: null, planType: null, primary: null, secondary: {...limit, usedPercent: 100}, credits: null}},
    rateLimitResetCredits: {availableCount: 0},
  })
  await assert.rejects(peer.call({...quota, params: {accountId: 'elsewhere'}}), {code: 'INVALID_MESSAGE'})
  await assert.rejects(domain.call('unpaired', quota), {code: 'CODEX_THREAD_NOT_ALLOWED'})
  rejectRead = true
  await assert.rejects(peer.call(quota), {code: 'CODEX_UPSTREAM_ERROR'})
  accountType = 'apiKey'
  await assert.rejects(peer.call(quota), {code: 'FEATURE_NOT_SUPPORTED'})
  rejectRead = false
  dropPeer = true
  await assert.rejects(peer.call(quota), {code: 'CODEX_CONNECTION_CLOSED'})

  const {HarnessRemoteBridge} = await import(pathToFileURL(join(directory, 'harness-account-bridge.cjs')).href)
  const ordinary = [{currency: 'CNY', balance: '1.2345'}, {currency: 'USD', balance: '0'}]
  const bonus = [{currency: 'USD', balance: '0.07'}]
  const input = {endpoint: 'account/getBalance', payload: {args: {client: {version: '0.1.0', locale: 'zh-CN', timezoneOffsetSeconds: 28800}}}}
  let result: unknown
  const bridge = new HarnessRemoteBridge({
    async dispatch(endpoint: string, payload: unknown, signal: AbortSignal) {
      assert.equal(endpoint, input.endpoint)
      assert.deepEqual(payload, input.payload)
      assert.ok(signal instanceof AbortSignal)
      return result
    },
  }, () => {}, {}, '0.1.0')
  result = {ok: true, value: {status: 'ready', value: ordinary.map(w => ({...w, id: 'private'})), bonusWallets: bonus, accountId: 'private'}}
  assert.deepEqual(await bridge.call(input), {ok: true, value: {status: 'ready', value: ordinary, bonusWallets: bonus}})
  result = {ok: true, value: null}
  assert.deepEqual(await bridge.call(input), result)
  result = {ok: true, value: {status: 'failed', diagnostic: 'private'}}
  assert.deepEqual(await bridge.call(input), {ok: true, value: {status: 'failed'}})
  result = {ok: false, error: {code: 'gateway/method-unavailable', message: 'private'}}
  await assert.rejects(bridge.call(input), {code: 'FEATURE_NOT_SUPPORTED'})
  result = {ok: false, error: {code: 'TIMEOUT', message: 'private'}}
  await assert.rejects(bridge.call(input), {code: 'DSH_BALANCE_READ_FAILED'})
  await assert.rejects(bridge.call({...input, payload: {args: {...input.payload.args, key: 'private'}}}), {code: 'INVALID_MESSAGE'})
  await assert.rejects(bridge.call({...input, endpoint: 'account/getProfile'}), {code: 'METHOD_NOT_ALLOWED'})

  // A third-party model server may also configure a credential named DEEPSEEK_API_KEY.
  const {readDshApiWallet} = await import(pathToFileURL(join(directory, 'account-quota.cjs')).href)
  const signal = new AbortController().signal
  for (const baseURL of ['http://api.deepseek.com', 'https://api.deepseek.com.example.com', 'https://api.deepseek.com:8443',
    'https://api.deepseek.com/other-service', 'https://api.deepseek.com/anthropic?tenant=custom']) {
    assert.deepEqual(await readDshApiWallet({baseURL, readKey: assert.fail}, signal, assert.fail), {status: 'custom-provider'})
  }
  const official = {baseURL: 'https://api.deepseek.com/anthropic', readKey: () => 'fixture'}
  assert.equal(await readDshApiWallet({...official, readKey: () => undefined}, signal, assert.fail), null)
  assert.deepEqual(await readDshApiWallet(official, signal, (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.deepseek.com/user/balance')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(init.headers, {Authorization: 'Bearer fixture', Accept: 'application/json'})
    return Response.json({accountId: 'private', balance_infos: [
      {currency: 'USD', total_balance: '1.002', topped_up_balance: '1.002', granted_balance: '0.00', private: true},
    ]})
  }), {status: 'ready', source: 'deepseek-api', totalWallets: [{currency: 'USD', balance: '1.002'}],
    value: [{currency: 'USD', balance: '1.002'}], bonusWallets: [{currency: 'USD', balance: '0.00'}]})
  assert.deepEqual(await readDshApiWallet(official, signal, () => new Response(null, {status: 401})), {status: 'key-rejected'})
  assert.deepEqual(await readDshApiWallet(official, signal, () => new Response(null, {status: 503})), {status: 'failed'})
})

test('DSH delegates wallet authorization only to the connected API-key route at the official destination', async () => {
  const {readDshApiWallet} = await import(new URL('../src/account-quota.mjs', import.meta.url).href)
  const url = 'https://api.deepseek.com/user/balance'
  const signal = new AbortController().signal
  const baseURL = 'https://api.deepseek.com/anthropic'
  const authorization = {kind: 'api-key', endpoint: url, headers: {authorization: 'Bearer fixture', extra: 'private'}}
  let result: typeof authorization | undefined = authorization
  let authorizations = 0
  const auth = {
    routeKind: (name: string) => name === 'deepseek-official' ? 'api-key' : undefined,
    async authorize(input: unknown, cancellation: AbortSignal) {
      authorizations++
      assert.deepEqual(input, {consumer: 'xw-code-host', accepts: ['api-key'], billing: 'api-key', destination: {url}})
      assert.equal(cancellation, signal)
      return result
    },
  }
  for (const custom of ['http://127.0.0.1:9876', 'https://api.deepseek.com/other']) {
    assert.deepEqual(await readDshApiWallet({baseURL: custom, auth}, signal, assert.fail), {status: 'custom-provider'})
  }
  const detached = {...auth, routeKind: () => undefined}
  assert.equal(await readDshApiWallet({baseURL, auth: detached}, signal, assert.fail), null)
  assert.equal(authorizations, 0)
  const connection = {baseURL, auth}
  const value = await readDshApiWallet(connection, signal, (target: string, init: RequestInit) => {
    assert.equal(target, url)
    assert.equal(init.signal, signal)
    assert.equal(init.redirect, 'error')
    assert.deepEqual(init.headers, {Authorization: 'Bearer fixture', Accept: 'application/json'})
    return Response.json({balance_infos: [{currency: 'CNY', total_balance: '3.50', topped_up_balance: '3.25', granted_balance: '0.25'}]})
  })
  assert.equal(authorizations, 1)
  assert.equal(value.totalWallets[0].balance, '3.50')
  for (result of [undefined, {...authorization, kind: 'account'}, {...authorization, endpoint: 'https://example.invalid/'}]) {
    assert.equal(await readDshApiWallet(connection, signal, assert.fail), null)
  }
  await assert.rejects(readDshApiWallet(connection, AbortSignal.abort(), assert.fail), {name: 'AbortError'})
  assert.equal(authorizations, 4)
})
