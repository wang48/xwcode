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
    absWorkingDir: root, entryPoints: ['src/codex-domain.mjs', 'src/harness-account-bridge.mjs'],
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
        rateLimits: {primary: {...limit, private: true}, credits: {hasCredits: true, unlimited: false, balance: '0.00', extra: 'private'}},
        rateLimitsByLimitId: {codex: {limitId: 'codex', secondary: {...limit, usedPercent: 100}, planType: 'private'}},
      }
    },
  }
  domain.available = true
  assert.deepEqual(await peer.call(quota), {
    rateLimits: {limitId: null, limitName: null, primary: limit, secondary: null, credits: {hasCredits: true, unlimited: false, balance: '0.00'}},
    rateLimitsByLimitId: {codex: {limitId: 'codex', limitName: null, primary: null, secondary: {...limit, usedPercent: 100}, credits: null}},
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
})
