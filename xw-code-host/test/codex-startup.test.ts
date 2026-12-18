import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('only an unused, verified private Codex startup process can be released', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xw-codex-startup-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  const previous = process.env.CODEX_HOME
  process.env.CODEX_HOME = dir
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
  })
  const vendor = resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor')
  const entry = join(dir, 'domain.cjs')
  await build({
    stdin:{
      resolveDir:resolve(import.meta.dirname, '..'),
      contents:`
        export {CodexRemoteDomain} from './src/codex-domain.mjs'
        export {CodexAppServerError} from './vendor/ds-harness-remote/dist/codex/app-server.js'
      `,
    },
    bundle:true, outfile:entry, platform:'node', format:'cjs',
    alias:{
      '@dsh-remote/client-core':join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol':join(vendor, 'protocol/index.ts'),
    },
  })
  const {CodexRemoteDomain, CodexAppServerError} = (await import(pathToFileURL(entry).href)).default
  const account = {method:'account/read', params:{refreshToken:false}}
  const context = {connectionId:'phone', peerDeviceId:'device'}
  function fixture() {
    const state = {launches:0, closed:0, checks:0, signedIn:true, pending:Promise.resolve(), failure:''}
    const domain = new CodexRemoteDomain({enabled:true, binary:'mock'}, {info() {},warn() {}}, () => {
      state.launches++
      let closed = false
      return {
        onInbound: () => () => {},
        onUnavailable: () => () => {},
        async start() {
          await state.pending
          if (closed) throw new Error('closed')
          if (state.failure) throw new CodexAppServerError(state.failure, 'mock startup failure')
        },
        isReady: () => !closed,
        async close() { if (!closed) state.closed++; closed = true },
        async call(method:string) {
          assert.equal(method, 'account/read')
          assert.equal(closed, false)
          state.checks++
          return {requiresOpenaiAuth:true, account:state.signedIn ? {type:'mock'} : null}
        },
      }
    }, [100, 200])
    domain.sharedAppServer = false
    return {state, domain}
  }

  await t.test('status and pairing stay available, concurrent requests and workspace checks wake one process', async () => {
    const {state, domain} = fixture()
    await domain.start()
    assert.equal(domain.status().available, true)
    assert.equal(domain.appServer, undefined)
    assert.equal(state.closed, 1)
    const peer = domain.createPeer(context, async () => {})
    assert.equal(state.launches, 1)
    domain.readKnownThread = async () => ({cwd:dir})
    const [workspace, a, b] = await Promise.all([
      domain.resolveThreadWorkspace('phone', 'thread'), peer.call(account), peer.call(account),
    ])
    assert.equal(workspace, dir)
    assert.equal(a.authenticated && b.authenticated, true)
    assert.equal(state.launches, 2)
    assert.equal(state.checks, 4)
    await peer.closeAll()
    assert.equal(state.closed, 1)
    const reconnected = domain.createPeer(context, async () => {})
    await reconnected.call(account)
    assert.equal(state.launches, 2)
    await domain.close()
    assert.equal(state.closed, 2)
  })

  await t.test('a first stream subscription wakes before authorization and receives notifications', async () => {
    const {state, domain} = fixture()
    await domain.start()
    const events: string[] = []
    const peer = domain.createPeer(context, async (event:string) => { events.push(event) })
    domain.readKnownThread = async (id:string) => {
      assert.equal(domain.appServer.isReady(), true)
      if (id !== 'visible') throw Object.assign(new Error('denied'), {code:'CODEX_THREAD_NOT_ALLOWED'})
      return {thread:{id, cwd:dir, status:{type:'idle'}}}
    }
    await peer.openStream({streamId:'one', threadId:'visible'})
    await assert.rejects(peer.openStream({streamId:'two', threadId:'private'}), {code:'CODEX_THREAD_NOT_ALLOWED'})
    assert.equal(peer.hasThreadSubscription('private'), false)
    await domain.handleInbound({kind:'notification', method:'turn/started', params:{threadId:'visible',turn:{id:'turn'}}})
    assert.ok(events.includes('codex.app.frame'))
    await peer.closeAll()
    assert.equal(state.launches, 2)
    assert.equal(state.closed, 1)
    await domain.close()
  })

  await t.test('a disconnected peer cannot submit after a concurrent wake', async () => {
    const {state, domain} = fixture()
    await domain.start()
    const peer = domain.createPeer(context, async () => {})
    let release!: () => void
    state.pending = new Promise<void>(resolve => { release = resolve })
    const pending = assert.rejects(peer.call(account), {code:'CODEX_CONNECTION_CLOSED'})
    assert.equal(state.launches, 2)
    await peer.closeAll()
    domain.createPeer(context, async () => {})
    release()
    await pending
    assert.equal(state.checks, 2)
    await domain.close()
  })

  await t.test('shutdown during wake and disabling while on standby cannot resurrect a process', async () => {
    const {state, domain} = fixture()
    await domain.start()
    const peer = domain.createPeer(context, async () => {})
    let release!: () => void
    state.pending = new Promise<void>(resolve => { release = resolve })
    const pending = assert.rejects(peer.call(account), {code:'CODEX_CONNECTION_CLOSED'})
    await domain.close()
    release()
    await pending
    assert.equal(state.launches, 2)
    assert.equal(state.closed, 2)
    assert.equal(domain.status().available, false)
    const disabled = fixture()
    await disabled.domain.start()
    await disabled.domain.reconfigure({enabled:false, binary:'mock'})
    assert.equal(disabled.domain.status().available, false)
    assert.equal(disabled.state.launches, 1)
    await disabled.domain.close()
  })

  await t.test('a failed initial or repeated account check stops the process and does not retry per call', async () => {
    for (const initial of [true, false]) {
      const {state, domain} = fixture()
      state.signedIn = initial
      await domain.start()
      assert.equal(domain.status().available, initial)
      state.signedIn = false
      const peer = domain.createPeer(context, async () => {})
      for (let i = 0; i < 2; i++) await assert.rejects(peer.call(account), {code:'CODEX_UNAVAILABLE'})
      assert.equal(domain.status().available, false)
      assert.equal(domain.status().error, 'CODEX_AUTH_REQUIRED')
      assert.equal(domain.restartTimer, undefined)
      assert.equal(state.launches, initial ? 2 : 1)
      assert.equal(state.closed, state.launches)
      await domain.close()
    }
  })

  await t.test('a transient wake failure retries startup once for concurrent peers without replaying their calls', async t => {
    t.mock.timers.enable({apis:['setTimeout']})
    const {state, domain} = fixture()
    await domain.start()
    const first = domain.createPeer(context, async () => {})
    const second = domain.createPeer({connectionId:'two', peerDeviceId:'tablet'}, async () => {})
    state.failure = 'CODEX_APP_SERVER_EXITED'
    await Promise.all([first, second].map(peer => assert.rejects(peer.call(account), {code:'CODEX_UNAVAILABLE'})))
    assert.equal(state.launches, 2)
    assert.equal(domain.status().restartAttempt, 1)
    state.failure = ''
    t.mock.timers.tick(99)
    assert.equal(state.launches, 2)
    t.mock.timers.tick(1)
    await domain.startPromise
    assert.equal(domain.status().available, true)
    assert.equal(state.launches, 3)
    assert.equal(state.checks, 2) // Only the initial and recovery account probes.
    assert.equal((await second.call(account)).authenticated, true)
    assert.equal(state.checks, 3)
    await domain.close()
  })

  await t.test('wake recovery respects the retry budget, configuration, shutdown and failed authorization', async t => {
    t.mock.timers.enable({apis:['setTimeout']})
    const cases = {'first probe':1, exhausted:4, disabled:2, closed:2, 'signed out':3}
    for (const [scenario, expectedLaunches] of Object.entries(cases)) {
      const {state, domain} = fixture()
      if (scenario === 'first probe') state.failure = 'CODEX_REQUEST_TIMEOUT'
      await domain.start()
      if (scenario !== 'first probe') {
        const peer = domain.createPeer(context, async () => {})
        state.failure = 'CODEX_REQUEST_TIMEOUT'
        await assert.rejects(peer.call(account), {code:'CODEX_UNAVAILABLE'})
        if (scenario === 'disabled') await domain.reconfigure({enabled:false, binary:'mock'})
        if (scenario === 'closed') await domain.close()
        if (scenario === 'signed out') {
          state.failure = ''
          state.signedIn = false
        }
      }
      for (const delay of [100, 200, 60_000]) {
        t.mock.timers.tick(delay)
        await domain.startPromise
      }
      assert.equal(state.launches, expectedLaunches, scenario)
      assert.equal(state.closed, state.launches)
      assert.equal(domain.status().available, false)
      if (scenario === 'signed out') assert.equal(domain.status().error, 'CODEX_AUTH_REQUIRED')
      assert.equal(domain.restartTimer, undefined)
      await domain.close()
    }
  })

  await t.test('disabling or closing during a retry does not leave another process or timer', async t => {
    t.mock.timers.enable({apis:['setTimeout']})
    for (const disable of [true, false]) {
      const {state, domain} = fixture()
      await domain.start()
      const peer = domain.createPeer(context, async () => {})
      state.failure = 'CODEX_APP_SERVER_EXITED'
      await assert.rejects(peer.call(account), {code:'CODEX_UNAVAILABLE'})
      let release!: () => void
      state.pending = new Promise<void>(done => { release = done })
      t.mock.timers.tick(100)
      assert.equal(state.launches, 3)
      const retry = domain.startPromise
      const stop = disable ? domain.reconfigure({enabled:false, binary:'mock'}) : domain.close()
      release()
      await Promise.all([stop, retry])
      t.mock.timers.tick(60_000)
      assert.equal(state.launches, 3)
      assert.equal(state.closed, 3)
      assert.equal(domain.status().available, false)
      assert.equal(domain.restartTimer, undefined)
      await domain.close()
    }
  })

  await t.test('shared processes and processes with existing peers stay connected', async () => {
    for (const shared of [true, false]) {
      const {state, domain} = fixture()
      domain.sharedAppServer = shared
      if (!shared) domain.createPeer(context, async () => {})
      await domain.start()
      assert.equal(domain.appServer.isReady(), true)
      assert.equal(state.closed, 0)
      await domain.close()
      assert.equal(state.closed, 1)
    }
  })
})
