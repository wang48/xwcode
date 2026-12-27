import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

test('Claude release is scoped to the authenticated idle owner and waits for calls, turns and approvals', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'xw-claude-handoff-')))
  const previous = process.env.CLAUDE_CONFIG_DIR
  const profile = join(dir, 'config')
  process.env.CLAUDE_CONFIG_DIR = profile
  t.after(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    await rm(dir, { recursive: true, force: true })
  })
  const entry = join(dir, 'gateway.cjs')
  await build({
    entryPoints: [resolve(import.meta.dirname, '../src/claude-gateway.mjs')], bundle: true,
    outfile: entry, platform: 'node', format: 'cjs',
    banner: { js: "const bundleUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { 'import.meta.url': 'bundleUrl' },
    alias: { '@dsh-remote/protocol': resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor/protocol/index.ts') },
  })
  const { AcpRemoteGateway } = (await import(pathToFileURL(entry).href)).default
  await t.test('a Claude prompt finishing after peer disconnect emits a content-free completion', async () => {
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [] }, { info() {}, warn() {} })
    const ids: string[] = []
    gateway.reportTask = (backend: string, id: string, kind: string, key: string) => {
      assert.deepEqual([backend, id, kind], ['claude', 'one', 'completed'])
      ids.push(key)
    }
    for (const stopReason of ['end_turn', 'cancelled', 'end_turn']) {
      const client = { call: async () => ({ stopReason }) }
      const task = { backend: 'claude', client }
      gateway.promptsInProgress.set('one', task)
      gateway.backendInstances.set('claude', { client })
      await gateway.runPromptInBackground('one', { prompt: 'private' }, task)
    }
    assert.equal(new Set(ids).size, 2)
    assert.equal(ids.length, 2)
  })
  await t.test('native handoff retires just one writer, preserving a blank session and unrelated approvals', async () => {
    const first = '1956133e-6d32-4a54-961e-56c74db9eb05'
    const second = '89749da6-82a9-42ff-a163-965af0352a81'
    const cwd = join(dir, 'work tree')
    const project = join(profile, 'projects', cwd.replace(/[^a-z0-9]/gi, '-'))
    const transcript = (id: string) => join(project, id + '.jsonl')
    const persist = (sessionId: string, content: string, directory = cwd) => writeFile(transcript(sessionId),
      JSON.stringify({ type: 'user', cwd: directory, sessionId, message: { role: 'user', content } }))
    await mkdir(cwd)
    await mkdir(project, { recursive: true })
    await persist(second, 'second')
    const backend = { id: 'claude', enabled: true, command: 'fixture' }
    const logger = { info() {}, warn() {} }
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [backend] }, logger)
    const client = gateway.createAcp('fixture', logger, backend)
    const workers: { closed: boolean; request: () => void; responses: number[] }[] = []
    const seen: string[] = []
    const selected: string[] = []
    // Simulate adapters that keep their query in memory even if session/load is
    // repeated. No CLI, ACP subprocess or external profile is used by this test.
    client.ready = true
    client.makeClient = () => {
      let conversation: string
      let context: string
      let inbound: (message: unknown) => void
      const worker = {
        closed: false, responses: [] as number[],
        onInbound(handler: typeof inbound) { inbound = handler }, onUnavailable() {},
        async start() {}, isReady: () => !worker.closed,
        async close() { worker.closed = true },
        async call(method: string, params: { cwd: string; sessionId: string; model: string }) {
          if (method === 'session/new') {
            assert.equal(params.cwd, cwd)
            conversation = first
            context = 'blank'
          } else if (method === 'session/load') {
            assert.equal(params.cwd, cwd)
            conversation = params.sessionId
            context ??= JSON.parse(await readFile(transcript(conversation), 'utf8')).message.content
          } else if (method === 'dsh/selectModel') {
            selected.push(params.model)
          } else if (method === 'session/prompt') {
            assert.equal(params.sessionId, conversation)
            seen.push(context)
            await persist(conversation, 'mobile')
            return { stopReason: 'end_turn' }
          } else assert.fail(method)
          return { sessionId: conversation }
        },
        request: () => inbound({ kind: 'request', id: 1, method: 'session/request_permission', params: {
          sessionId: conversation, options: [{ kind: 'allow_once', optionId: 'once' }],
        } }),
        async respond(id: number) { worker.responses.push(id) },
      }
      workers.push(worker)
      return worker
    }
    const unsubscribeInbound = client.onInbound((message: unknown) => {
      gateway.inboundChain = gateway.inboundChain.then(() => gateway.handleInbound('claude', message))
    })
    gateway.backendInstances.set('claude', { client, unsubscribeInbound, unsubscribeUnavailable() {} })
    gateway.available = true
    gateway.peers.set('phone', { hasStreamFor: () => false, async publishInbound() {}, async closeAll() {} })
    gateway.sessionCwds.set(second, { backend: 'claude', cwd })
    gateway.sessionBackends.set(second, 'claude')
    const release = (sessionId: string) => gateway.call('phone', { method: 'xw/releaseClaudeInput', params: { sessionId } })
    const load = (sessionId: string) => gateway.call('phone', { method: 'session/load', params: { backend: 'claude', sessionId } })
    let turn: Promise<void>
    const runTurn = gateway.runPromptInBackground.bind(gateway)
    gateway.runPromptInBackground = (...args: unknown[]) => (turn = runTurn(...args))
    const prompt = async () => {
      const result = await gateway.call('phone', { method: 'session/prompt', params: {
        backend: 'claude', sessionId: first, prompt: [{ type: 'text', text: 'continue' }],
      } })
      assert.equal(result.accepted, true)
      await turn
      assert.equal(gateway.promptsInProgress.has(first), false)
    }
    try {
      const result = await gateway.call('phone', { method: 'session/new', params: { backend: 'claude', cwd } })
      assert.equal(result.sessionId, first)
      assert.deepEqual(await release(first), { released: true })
      assert.equal(workers[0]?.closed, false)
      await prompt()
      const loading = client.call('session/load', { sessionId: second, cwd })
      await assert.rejects(client.call('session/load', { sessionId: second, cwd: dir }), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await loading
      await load(second)
      assert.deepEqual(seen, ['blank'])
      assert.equal(workers.length, 2)
      await assert.rejects(client.call('session/load', { sessionId: second, cwd: dir }), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      // The two adapter processes deliberately use the same request ID.
      workers[0]!.request()
      workers[1]!.request()
      await gateway.inboundChain
      const approvals = [...gateway.approvals.keys()]
      assert.equal(approvals.length, 2)
      assert.deepEqual(await release(first), { released: false })
      await gateway.respond('phone', { requestHandle: approvals[0], decision: 'allow-once' })
      assert.deepEqual(await release(first), { released: true })
      assert.deepEqual(workers.map(w => w.responses), [[1], []])
      assert.deepEqual(workers.map(w => w.closed), [true, false])
      assert.equal(gateway.approvals.has(approvals[1]), true)
      assert.equal(gateway.sessionOwners.get(second), 'phone')

      await persist(first, 'desktop', dir)
      await assert.rejects(load(first), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await persist(first, 'desktop')
      const markers = join(profile, 'sessions')
      const marker = join(markers, `${process.pid}.json`)
      await mkdir(markers)
      await writeFile(marker, JSON.stringify({ sessionId: first, pid: process.pid }))
      await assert.rejects(prompt(), { code: 'session/writer-held' })
      assert.equal(workers.length, 2)
      await rm(marker)
      await prompt()
      assert.deepEqual(seen, ['blank', 'desktop'])
      assert.equal(workers.length, 3)
      await gateway.call('phone', { method: 'dsh/selectModel', params: { backend: 'claude', sessionId: first, model: 'fixture-model' } })
      assert.deepEqual(await release(first), { released: true })
      await load(first)
      assert.deepEqual(selected, ['fixture-model', 'fixture-model'])
      assert.deepEqual(await release(first), { released: true })
      await persist(first, 'updated by native client')
      await load(first)
      assert.equal(selected.length, 2)
      await gateway.respond('phone', { requestHandle: approvals[1], decision: 'allow-once' })
      assert.deepEqual(workers[1]?.responses, [1])
      gateway.dropPeer('phone')
      assert.ok(workers.every(w => w.closed))
    } finally {
      await gateway.close()
    }
  })
  await t.test('an idle receipt binds the trusted project only on local IPC, ignoring a peer-supplied path', async () => {
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [] })
    const id = '1956133e-6d32-4a54-961e-56c74db9eb05'
    const cwd = join(dir, 'work tree')
    const local: unknown[] = []
    const previous = process.env.XW_NATIVE_HANDOFF
    const original = Object.getOwnPropertyDescriptors(process)
    Object.defineProperties(process, {
      connected: { configurable: true, value: true },
      send: { configurable: true, value: (message: unknown) => local.push(message) },
    })
    process.env.XW_NATIVE_HANDOFF = '1'
    try {
      gateway.sessionBackends.set(id, 'claude')
      gateway.peers.set('here', { hasStreamFor: () => false })
      const request = () => gateway.call('here', { method: 'xw/releaseClaudeInput', params: {
        sessionId: id, forDesktop: true, cwd: dir,
      } })
      assert.deepEqual(await request(), { released: true })
      gateway.sessionCwds.set(id, { backend: 'claude', cwd })
      const result = await request()
      assert.equal(typeof result.receipt, 'string')
      assert.deepEqual(result, { released: true, receipt: result.receipt })
      assert.deepEqual(local, [{ type: 'xw-claude-idle', id, cwd, receipt: result.receipt }])
    } finally {
      if (previous === undefined) delete process.env.XW_NATIVE_HANDOFF
      else process.env.XW_NATIVE_HANDOFF = previous
      for (const key of ['connected', 'send'] as const) {
        if (original[key]) Object.defineProperty(process, key, original[key])
        else Reflect.deleteProperty(process, key)
      }
    }
  })
  await t.test('desktop release waits for the adapter to stop and rechecks concurrent ownership', async () => {
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [] })
    const id = 'release-race'
    let finish!: () => void
    const stopping = new Promise<void>(resolve => { finish = resolve })
    const client = { releaseSession: () => stopping }
    gateway.backendInstances.set('claude', { client })
    gateway.sessionBackends.set(id, 'claude')
    gateway.sessionOwners.set(id, 'original')
    for (const peer of ['original', 'new']) gateway.peers.set(peer, { hasStreamFor: () => false })
    const handoff = gateway.call('original', { method: 'xw/releaseClaudeInput', params: { sessionId: id } })
    gateway.assertStreamable('new', id)
    finish()
    assert.deepEqual(await handoff, { released: false })
    assert.equal(gateway.sessionOwners.get(id), 'new')
  })
  const gateway = new AcpRemoteGateway({ enabled: true, backends: [] })
  const id = 'one-conversation'
  let openStream = false
  gateway.peers.set('owner', { hasStreamFor: () => openStream })
  gateway.peers.set('another', { hasStreamFor: () => false })
  gateway.sessionOwners.set(id, 'owner')
  gateway.sessionBackends.set(id, 'claude')
  gateway.sessionPermissions.set(id, 'workspace-write')
  const release = (peer: string) => gateway.call(peer, { method: 'xw/releaseClaudeInput', params: { sessionId: id } })
  await assert.rejects(release('unconnected'))
  assert.deepEqual(await release('another'), { released: false })
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  openStream = true
  assert.deepEqual(await release('owner'), { released: false })
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  openStream = false
  gateway.activeCalls.set(id, 1)
  gateway.promptsInProgress.set(id, {})
  gateway.approvals.set('pending-handle', { sessionId: id })
  assert.deepEqual(await release('owner'), { released: false })
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  gateway.activeCalls.delete(id)
  gateway.releaseIfIdle(id)
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  gateway.promptsInProgress.delete(id)
  gateway.releaseIfIdle(id)
  assert.equal(gateway.sessionOwners.get(id), 'owner')
  gateway.approvals.clear()
  gateway.releaseIfIdle(id)
  assert.equal(gateway.sessionOwners.has(id), false)
  assert.equal(gateway.sessionPermissions.has(id), false)
  assert.deepEqual(await release('owner'), { released: true })
  gateway.approvals.set('no-owner', { sessionId: id })
  assert.deepEqual(await release('another'), { released: false })
  gateway.approvals.clear()
  gateway.assertStreamable('another', id)
  assert.deepEqual(await release('owner'), { released: false })
  assert.equal(gateway.sessionOwners.get(id), 'another')
  gateway.sessionBackends.set(id, 'hermes')
  assert.deepEqual(await release('another'), { released: false })
  assert.equal(gateway.sessionOwners.get(id), 'another')
})
