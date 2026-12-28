import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import test, { type TestContext } from 'node:test'
import { build } from 'esbuild'

// Exercise the real catalog and pinned gateway from an empty sessionCwds map.
// No user profile, network, adapter installation or Claude account is needed.
test('Claude Desktop Code discovery and independent read/text permissions', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'xw-desktop-code-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const entry = join(root, 'test.cjs')
  await build({
    stdin: { contents: `export { AcpRemoteGateway } from './claude-gateway.mjs';
      export { ClaudeWriters } from './claude-writers.mjs'; export { ClaudeDesktopCatalog } from './claude-desktop.mjs'`,
      resolveDir: resolve(import.meta.dirname, '../src') },
    bundle: true, outfile: entry, platform: 'node', format: 'cjs',
    banner: { js: "const bundleUrl = require('node:url').pathToFileURL(__filename).href;" },
    define: { 'import.meta.url': 'bundleUrl' },
    alias: { '@dsh-remote/protocol': resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor/protocol/index.ts') },
  })
  const require = createRequire(import.meta.url)
  const { AcpRemoteGateway, ClaudeWriters, ClaudeDesktopCatalog } = require(entry)
  const account = randomUUID(), org = randomUUID(), id = randomUUID(), alias = 'local_' + randomUUID()
  const cwd = join(root, 'project one'), other = join(root, 'project-one')
  await mkdir(cwd); await mkdir(other)
  const profile = join(root, 'native')
  const project = (path: string) => join(profile, 'projects', path.replace(/[^a-z0-9]/gi, '-'))
  const transcript = (sid: string, path = cwd) => join(project(path), sid + '.jsonl')
  const env = { CLAUDE_CONFIG_DIR: profile, APPDATA: join(root, 'Roaming'), LOCALAPPDATA: join(root, 'Local') }
  const mac = join(root, 'Library', 'Application Support')
  const options = { home: root, env, platform: 'darwin' }
  const dir = (base: string, name = 'Claude') => join(base, name, 'claude-code-sessions', account, org)
  const index = (sessionId = alias, folder = dir(mac)) => join(folder, sessionId + '.json')
  const record = { sessionId: alias, cliSessionId: id, cwd, title: 'Desktop review', isArchived: false }
  const message = { sessionId: id, cwd, type: 'user', message: { role: 'user', content: 'first question' } }
  const json = (value: unknown) => JSON.stringify(value)
  await mkdir(project(cwd), { recursive: true })
  await mkdir(dir(mac), { recursive: true })
  const save = () => writeFile(index(), json(record))
  await save()
  await writeFile(transcript(id), json(message))
  const logger = { info() {}, warn() {} }
  async function start(mode: 'text' | 'read' | 'acp', send?: (params: unknown) => Promise<unknown>) {
    const backend = { id: 'claude', enabled: true, command: join(root, 'fixture-cli'), desktopMode: mode }
    const client = new ClaudeWriters(backend.command, logger, undefined, { desktopMode: mode, desktopOptions: options })
    if (mode === 'acp') {
      // Stub only the adapter processes. The gateway, load, writer and index
      // verification all run against the same isolated project as text mode.
      client.start = async () => { client.ready = true }
      client.request = async (method: string) => {
        assert.equal(method, 'session/list')
        return { sessions: [] }
      }
      client.makeClient = () => ({
        onInbound() {}, onUnavailable() {}, async start() {}, async close() {}, isReady: () => true,
        call(method: string, params: unknown) {
          if (method === 'session/load') return Promise.resolve({ sessionId: id })
          assert.equal(method, 'session/prompt')
          assert.ok(send)
          return send(params)
        },
      })
    }
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [backend] }, logger, () => client)
    await gateway.start()
    assert.equal(gateway.isAvailable(), true)
    const frames: { params: { update: { sessionUpdate: string } } }[] = []
    gateway.peers.set('phone', { hasStreamFor: () => false, async failStreams() {}, async closeAll() {} })
    gateway.publishToSession = async (_id: string, frame: typeof frames[number]) => frames.push(frame)
    const call = (method: string, params = {}) => gateway.call('phone', { method,
      params: method === 'dsh/directoryList' || method === 'session/cancel' ? params : { backend: 'claude', ...params } })
    return { gateway, call, frames, roots: () => call('dsh/workspaceList'),
      history: () => call('dsh/sessionHistory', { sessionId: id }), list: () => call('dsh/sessionList', { path: cwd }) }
  }

  await t.test('macOS (both profiles) and Windows (Roaming, Local and MSIX) match the original UUID, not the display ID', async () => {
    for (const [base, platform, name] of [[mac, 'darwin', 'Claude'], [mac, 'darwin', 'Claude-3p'],
      [env.APPDATA, 'win32', 'Claude'], [env.LOCALAPPDATA, 'win32', 'Claude'], [env.LOCALAPPDATA, 'win32', 'Claude-3p'],
      [join(env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming'), 'win32', 'Claude']] as const) {
      const folder = dir(base, name)
      await mkdir(folder, { recursive: true })
      await writeFile(index(alias, folder), json(record))
      const catalog = new ClaudeDesktopCatalog({ ...options, platform })
      const page = await catalog.merge({ sessions: [] }, {})
      assert.equal(page.sessions.length, 1)
      assert.equal(page.sessions[0].sessionId, id)
      assert.equal(page.sessions[0].title, record.title)
      assert.deepEqual(Object.keys(page.sessions[0]).sort(), ['cwd', 'sessionId', 'title', 'updatedAt'])
      await rm(index(alias, folder))
    }
    await save()
  })

  await t.test('a completed scan reports only the number of verified sessions and a local reason when empty', async () => {
    const reports: unknown[] = []
    const catalog = new ClaudeDesktopCatalog(options, (report: unknown) => reports.push(report))
    const scan = async (count: number, reason?: string) => {
      const page = await catalog.merge({ sessions: [] }, {})
      assert.equal(page.sessions.length, count)
      assert.deepEqual(reports.splice(0), [reason ? { count, reason } : { count }])
      assert.deepEqual(Object.keys(page), ['sessions'])
    }
    assert.equal(reports.length, 0, 'no implicit scan on construction')
    await rm(index())
    await scan(0, 'empty')
    await writeFile(index(), '{')
    await scan(0, 'unreadable')
    await writeFile(index(), json({ ...record, cliSessionId: undefined }))
    await scan(0, 'identity')
    await writeFile(index(), json({ ...record, isRemote: true }))
    await scan(0, 'excluded')
    await writeFile(index(), json({ ...record, cwd: join(root, 'gone') }))
    await scan(0, 'project')
    await save()
    await rm(transcript(id))
    await scan(0, 'history')
    await writeFile(transcript(id), json({ ...message, cwd: other }))
    await scan(0, 'mismatch')
    await writeFile(transcript(id), json(message))
    const duplicate = 'local_' + randomUUID()
    await writeFile(index(duplicate), json({ ...record, sessionId: duplicate, isArchived: true }))
    await scan(0, 'conflict')
    await writeFile(index(duplicate), json({ ...record, sessionId: duplicate }))
    await scan(1)
    await rm(index())
    await rm(index(duplicate))
    await scan(0, 'empty') // old tombstones are not evidence of a new conflict
    await writeFile(index(), json({ ...record, isArchived: true }))
    await writeFile(index(duplicate), json({ ...record, sessionId: duplicate, cliSessionId: randomUUID() }))
    await scan(0, 'history')
    await rm(index(duplicate))
    await save()
    await Promise.all([catalog.merge({ sessions: [] }, {}), catalog.merge({ sessions: [] }, {})])
    assert.deepEqual(reports, [{ count: 1 }], 'concurrent requests share a single scan')
  })

  await t.test('rejects unverified, ambiguous, non-local, stale and sidechain records', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    const list = async () => (await catalog.merge({ sessions: [] }, {})).sessions
    for (const patch of [{ sessionId: 'local_' + id }, { cwd: other }, { cliSessionId: undefined },
      { cliSessionId: alias }, { isArchived: true }, { isRemote: true }, { isCloud: true }, { sshHost: 'example' },
      { environmentType: 'ssh' }, { sessionType: 'cowork' }, { worktreePath: other }]) {
      await writeFile(index(), json({ ...record, ...patch }))
      assert.deepEqual(await list(), [], json(patch))
    }
    await save()
    for (const patch of [{ sessionId: randomUUID() }, { agentId: 'worker' }, { isSidechain: true },
      { remoteSessionId: 'remote' }, { entrypoint: 'cloud' }, { entrypoint: 'chat' }, { cwd: other }]) {
      await writeFile(transcript(id), json(message) + '\n' + json({ ...message, ...patch }))
      assert.deepEqual(await list(), [])
    }
    await writeFile(transcript(id), json(message))
    const duplicate = 'local_' + randomUUID()
    await writeFile(index(duplicate), json({ ...record, sessionId: duplicate }))
    assert.equal((await list()).length, 1)
    await writeFile(index(duplicate), json({ ...record, sessionId: duplicate, cwd: other }))
    assert.deepEqual(await list(), [])
    await rm(index(duplicate))
    if (process.platform !== 'win32') {
      await rm(index())
      await writeFile(join(root, 'redirect'), json(record))
      await symlink(join(root, 'redirect'), index())
      assert.deepEqual(await list(), [])
      await rm(index()); await save()
    }
    await writeFile(index(), '{')
    assert.deepEqual(await list(), [])
    await save()
  })

  await t.test('Code indexes exclude other desktop modes, non-local runtimes and projects moved to the cloud', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    const list = async (patch: object) => {
      await writeFile(index(), json({ ...record, ...patch }))
      // An ACP row for the same UUID must not reintroduce an excluded index.
      return (await catalog.merge({ sessions: [{ sessionId: id, cwd }] }, {})).sessions
    }
    try {
      assert.equal((await list({ recordKind: 'ccd' })).length, 1)
      for (const patch of [{ recordKind: 'cowork' }, { recordKind: 'unknown' }, { processName: 'legacy' },
        { sourceSessionDir: 'export' }, { recordKind: 'ccd', movedToCloud: { cloudSessionId: randomUUID() } },
        { recordKind: 'ccd', sshRemoteTranscriptPath: '/remote/transcript' }, { recordKind: 'ccd', wslConfig: {} }]) {
        assert.deepEqual(await list(patch), [], json(patch))
        await assert.rejects(catalog.verify(id, cwd, true), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      }
      assert.equal((await list({})).length, 1, 'legacy local Code index')
    } finally { await save() }
  })

  const first = { ...message, uuid: randomUUID(), parentUuid: null }
  const rewind = { cliSessionId: id, forkPoint: first.uuid, at: Date.now() }
  const pendingStates = [
    ['import awaiting confirmation', { importedFrom: 'terminal' }],
    ['unconfirmed import', { importedFrom: 'terminal', resumeConfirmed: false }],
    ['staged transcript', { importedFrom: 'terminal', resumeConfirmed: true, stagedTranscriptPath: join(root, 'staged.jsonl') }],
    ['pending rewind', { pendingRewind: rewind }],
    ['rewind after undo ended', { pendingRewind: { ...rewind, undoEnded: true } }],
  ] as const
  for (const [state, patch] of pendingStates) await t.test(`${state} cannot reuse the previous transcript for the same UUID`, async () => {
    const reports: unknown[] = []
    const catalog = new ClaudeDesktopCatalog(options, (report: unknown) => reports.push(report))
    const list = async () => (await catalog.merge({ sessions: [{ sessionId: id, cwd }] }, {})).sessions
    const set = (fields: object) => writeFile(index(), json({ ...record, recordKind: 'ccd', ...fields }))
    const denied = { code: 'ACP_WORKSPACE_UNAVAILABLE' }
    const reply = { ...first, type: 'assistant', uuid: randomUUID(), parentUuid: first.uuid,
      message: { role: 'assistant', content: 'old branch' } }
    try {
      await writeFile(transcript(id), [first, reply].map(json).join('\n'))
      assert.equal((await list()).length, 1)
      assert.equal((await catalog.history(id, cwd)).at(-1).text, 'old branch')
      await set(patch)
      // The old file still has a matching ID and cwd. A previously open chat
      // must not expose that branch, even before the next catalog refresh.
      await assert.rejects(catalog.history(id, cwd), denied)
      await assert.rejects(catalog.verify(id, cwd, true), denied)
      await assert.rejects(catalog.verifyAcpWriter(id, cwd), denied)
      assert.deepEqual(await list(), [], 'the ACP row must not restore access')
      assert.deepEqual(reports.at(-1), { count: 0, reason: 'pending' })
      await writeFile(transcript(id), json({ ...message, message: { role: 'user', content: 'confirmed branch' } }))
      await set({ importedFrom: 'terminal', resumeConfirmed: true, pendingRewind: null })
      await assert.rejects(catalog.history(id, cwd), denied, 'require a fresh listing after exclusion')
      assert.equal((await list()).length, 1)
      assert.deepEqual((await catalog.history(id, cwd)).map((e: { text: string }) => e.text), ['confirmed branch'])
      assert.ok((await catalog.verifyAcpWriter(id, cwd)).version)
    } finally {
      await writeFile(transcript(id), json(message))
      await save()
    }
  })

  await t.test('normal CLI adoption and inapplicable rewind markers leave the verified session available', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    try {
      for (const fields of [
        { fromCliTranscript: true, adoptedFromOtherSurface: true },
        { importedFrom: 'terminal', resumeConfirmed: true, stagedTranscriptPath: null },
        { pendingRewind: { ...rewind, cliSessionId: randomUUID() } },
        { pendingRewind: { ...rewind, forkPoint: 'invalid' } },
        { pendingRewind: { ...rewind, at: null } },
      ]) {
        await writeFile(index(), json({ ...record, recordKind: 'ccd', ...fields }))
        assert.equal((await catalog.merge({ sessions: [] }, {})).sessions.length, 1, json(fields))
        assert.ok((await catalog.verify(id, cwd, true)).version)
      }
    } finally { await save() }
  })

  await t.test('persisted Code turns and interrupted approvals prevent writes without a CLI marker', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    const check = () => catalog.verify(id, cwd, true)
    const state = (patch: object) => writeFile(index(), json({ ...record, recordKind: 'ccd', ...patch }))
    try {
      await state({ turnOpenAt: null, interruptedAwaitingPerson: null })
      await catalog.merge({ sessions: [] }, {})
      assert.ok((await check()).version)
      for (const patch of [{ turnOpenAt: Date.now() }, { interruptedByQuitAt: Date.now(), interruptedAtPermissionsCard: true },
        { interruptedByQuitAt: Date.now(), interruptedAwaitingPerson: true }]) {
        await state(patch)
        assert.equal((await catalog.history(id, cwd))[0].text, 'first question')
        await assert.rejects(check(), { code: 'session/writer-held' }, json(patch))
        await assert.rejects(catalog.verifyAcpWriter(id, cwd), { code: 'session/writer-held' })
        await state({ interruptedAwaitingPerson: false })
        assert.ok((await check()).version)
      }
      for (const stale of [{ interruptedAwaitingPerson: true }, { interruptedAtPermissionsCard: true },
        { interruptedByQuitAt: Date.now(), interruptedAwaitingPerson: false }]) {
        await state(stale)
        assert.ok((await check()).version, 'no interrupted decision remains')
      }
    } finally { await save() }
  })

  await t.test('rechecks every mapped window for new activity or an archive and notices a released writer', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    // An untitled second window sorts ahead of the original. Keep the real title.
    const duplicate = 'local_00000000-0000-4000-8000-000000000000'
    const second = (patch = {}) => writeFile(index(duplicate), json({ ...record, title: undefined, sessionId: duplicate, ...patch }))
    try {
      await second({ isRunning: true })
      const { sessions } = await catalog.merge({ sessions: [] }, {})
      assert.equal(sessions.length, 1)
      assert.equal(sessions[0].title, record.title)
      const verify = () => catalog.verify(id, cwd, true)
      await assert.rejects(verify(), { code: 'session/writer-held' })
      await second()
      assert.ok((await verify()).version)
      await writeFile(index(), json({ ...record, hasPendingPermission: true }))
      await assert.rejects(verify(), { code: 'session/writer-held' })
      await save()
      await second({ isArchived: true })
      await assert.rejects(verify(), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
    } finally { await rm(index(duplicate), { force: true }); await save() }
  })

  await t.test('a second Desktop window opened after the mobile listing can block a write without a CLI marker', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    const folder = dir(mac, 'Claude-3p')
    const alias2 = 'local_' + randomUUID()
    const file = index(alias2, folder)
    const verify = () => catalog.verify(id, cwd, true)
    await mkdir(folder, { recursive: true })
    assert.equal((await catalog.merge({ sessions: [] }, {})).sessions.length, 1)
    try {
      await writeFile(file, json({ ...record, sessionId: alias2, hasPendingPermission: true }))
      await assert.rejects(verify(), { code: 'session/writer-held' })
      assert.ok((await catalog.verify(id, cwd)).version)
      await writeFile(file, json({ ...record, sessionId: alias2, cwd: other }))
      await assert.rejects(verify(), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await writeFile(file, json({ ...record, sessionId: alias2, cliSessionId: randomUUID(), isRunning: true }))
      await catalog.merge({ sessions: [] }, {})
      assert.ok((await verify()).version)
      await writeFile(file, json({ ...record, sessionId: alias2, isRunning: true }))
      await assert.rejects(verify(), { code: 'session/writer-held' })
      await rm(file)
      assert.ok((await verify()).version)
    } finally { await rm(file, { force: true }) }
  })

  // pageshow starts both RPCs. Finish one sidebar scan while the previous
  // selection is opening its transcript, independent of filesystem timing.
  function onTranscriptOpen(t: TestContext, refresh: () => Promise<unknown>) {
    const fs = require('node:fs/promises') as typeof import('node:fs/promises')
    const open = fs.open
    let completed = false
    const hook = t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
      if (args[0] === transcript(id)) {
        hook.mock.restore()
        await refresh()
        completed = true
      }
      return open(...args)
    })
    t.after(() => assert.ok(completed, 'the concurrent catalog scan must finish'))
  }

  await t.test('a second window can change the active branch during history without a sidebar refresh', async t => {
    const client = new ClaudeWriters('fixture', logger, undefined, { desktopMode: 'acp', desktopOptions: options })
    const second = 'local_' + randomUUID()
    const extra = index(second, dir(mac, 'Claude-3p'))
    const otherRow = { cwd, title: record.title, sessionId: randomUUID() }
    const list = () => client.desktop.merge({ sessions: [{ sessionId: id, cwd }, otherRow] }, {})
    await mkdir(dir(mac, 'Claude-3p'), { recursive: true })
    try {
      await list()
      const { version } = await client.desktop.verifyAcpWriter(id, cwd)
      const send = t.mock.fn()
      client.live.set(id, { cwd, version, client: { call: send } })
      onTranscriptOpen(t, () => writeFile(extra, json({ ...record, sessionId: second, pendingRewind: rewind })))
      await assert.rejects(client.history(id, cwd), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await assert.rejects(client.call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'not sent' }] }),
        { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      assert.equal(send.mock.callCount(), 0)
      assert.deepEqual((await list()).sessions, [otherRow])
      await assert.rejects(client.history(id, cwd), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
    } finally {
      client.live.clear()
      await client.close()
      await rm(extra, { force: true })
    }
  })

  await t.test('a foreground catalog refresh can add a busy window during a read without invalidating history', async t => {
    const { gateway, roots, history, call } = await start('text')
    const second = 'local_' + randomUUID()
    const extra = index(second, dir(mac, 'Claude-3p'))
    try {
      await roots()
      await mkdir(dir(mac, 'Claude-3p'), { recursive: true })
      await writeFile(extra, json({ ...record, sessionId: second, hasPendingPermission: true }))
      const send = () => call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'not sent' }] })
      await assert.rejects(send(), { code: 'session/writer-held' })
      assert.deepEqual(await call('xw/releaseClaudeInput', { sessionId: id }), { released: true })
      onTranscriptOpen(t, roots)
      assert.equal((await history()).events[0].text, 'first question')
      assert.equal(gateway.sessionOwners.size, 0)
      await assert.rejects(send(), { code: 'session/writer-held' })
    } finally {
      await gateway.close()
      await rm(extra, { force: true })
    }
  })

  for (const operation of ['history', 'write']) await t.test(`a new window during ${operation} cannot authorize a stale selection`, async t => {
    const catalog = new ClaudeDesktopCatalog(options)
    const second = 'local_' + randomUUID()
    const extra = index(second)
    const row = { ...record, sessionId: second }
    await catalog.merge({ sessions: [] }, {})
    onTranscriptOpen(t, async () => {
      await writeFile(extra, json(row))
      await catalog.merge({ sessions: [] }, {})
      // The new mapping was valid during discovery, but is no longer valid
      // by the time history is returned. A write must not retry even if idle.
      if (operation === 'history') await writeFile(extra, json({ ...row, worktreePath: other }))
    })
    try {
      await assert.rejects(catalog.verify(id, cwd, operation === 'write'), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      if (operation === 'write') assert.ok((await catalog.verify(id, cwd, true)).version, 'a new explicit attempt may verify the idle window')
    } finally { await rm(extra, { force: true }) }
  })

  await t.test('ACP pagination keeps unrelated CLI rows but never double-lists Desktop or resurrects an archive', async () => {
    const catalog = new ClaudeDesktopCatalog(options)
    const otherRow = { cwd, title: record.title, sessionId: randomUUID() }
    const duplicate = { ...otherRow, sessionId: id }
    const page = await catalog.merge({ sessions: [duplicate, otherRow], nextCursor: 'second' }, {})
    assert.deepEqual(page.sessions.map((r: { sessionId: string }) => r.sessionId).sort(), [otherRow.sessionId, id].sort())
    assert.equal(page.nextCursor, 'second')
    assert.deepEqual((await catalog.merge({ sessions: [duplicate] }, { cwd, cursor: 'second' })).sessions, [])
    await writeFile(index(), json({ ...record, isArchived: true }))
    assert.deepEqual((await catalog.merge({ sessions: [duplicate] }, {})).sessions, [])
    await save()
  })

  await t.test('a CLI session that gains its first Code tab cannot keep writing as an unmapped ACP selection', async () => {
    const client = new ClaudeWriters('fixture', logger, undefined, { desktopMode: 'acp', desktopOptions: options })
    await rm(index())
    try {
      const cli = { sessionId: id, cwd, title: 'CLI' }
      await client.desktop.merge({ sessions: [cli] }, {})
      assert.equal(client.desktop.has(id), false)
      await writeFile(index(), json({ ...record, isRunning: true }))
      await assert.rejects(client.call('session/load', { sessionId: id, cwd }), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      const writer = { cwd, client: { async call() { assert.fail('must not submit stale input') } } }
      client.live.set(id, writer)
      const prompt = () => client.call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'test' }] })
      await assert.rejects(prompt(), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await client.desktop.merge({ sessions: [cli] }, {})
      await assert.rejects(prompt(), { code: 'session/writer-held' })
    } finally {
      client.live.clear()
      await client.close()
      await save()
    }
  })

  for (const arrival of ['before', 'during']) await t.test(`a Code tab acquired ${arrival} phone history replay takes precedence over the old ACP catalog`, async () => {
    const client = new ClaudeWriters('fixture', logger, undefined, { desktopMode: 'acp', desktopOptions: options })
    const backend = { id: 'claude', enabled: true, command: 'fixture', desktopMode: 'acp' }
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [backend] }, logger, () => client)
    client.ready = true
    gateway.available = true
    gateway.backendInstances.set('claude', { client, unsubscribeInbound() {}, unsubscribeUnavailable() {} })
    gateway.peers.set('phone', { hasStreamFor: () => false, async closeAll() {} })
    gateway.sessionCwds.set(id, { backend: 'claude', cwd })
    gateway.sessionBackends.set(id, 'claude')
    const history = () => gateway.call('phone', { method: 'dsh/sessionHistory', params: { sessionId: id, backend: 'claude' } })
    const first = { ...message, uuid: randomUUID(), parentUuid: null }
    const reply = { ...first, type: 'assistant', uuid: randomUUID(), parentUuid: first.uuid,
      message: { role: 'assistant', content: [{ type: 'text', text: 'from Code' }] } }
    let readers = 0
    client.makeClient = () => ({
      onInbound() {}, async start() {}, async close() {},
      async call() {
        if (++readers === 2 && arrival === 'during') await save()
        return { sessionId: id }
      },
    })
    await rm(index())
    try {
      await client.desktop.merge({ sessions: [{ sessionId: id, cwd }] }, {})
      assert.deepEqual((await history()).events, [])
      assert.equal(readers, 1)
      await writeFile(transcript(id), [first, reply].map(json).join('\n'))
      if (arrival === 'before') await save()
      const result = await history()
      assert.deepEqual(result.events.map((e: { text: string }) => e.text), ['first question', 'from Code'])
      const expected = arrival === 'before' ? 1 : 2
      assert.equal(readers, expected)
      assert.equal(gateway.sessionOwners.size, 0)
      await writeFile(index(), json({ ...record, isArchived: true }))
      await assert.rejects(history(), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await rm(index())
      await assert.rejects(history(), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      assert.equal(readers, expected)
    } finally {
      await gateway.close()
      await writeFile(transcript(id), json(message))
      await save()
    }
  })

  await t.test('a failed ACP startup leaves the authorized Desktop catalog available with read-only health', async () => {
    const backend = { id: 'claude', enabled: true, command: join(root, 'no-adapter'), desktopMode: 'acp' }
    const gateway = new AcpRemoteGateway({ enabled: true, backends: [backend] }, logger,
      () => new ClaudeWriters(backend.command, logger, () => { throw new Error('adapter offline') },
        { desktopMode: 'acp', desktopOptions: options }))
    try {
      await gateway.start()
      assert.equal(gateway.status().claudeDesktopMode, 'read')
      assert.deepEqual(gateway.status().availableBackends, ['claude'])
      const client = gateway.requireAcp('claude')
      assert.equal((await client.call('session/list', {})).sessions[0].sessionId, id)
      await assert.rejects(client.call('session/load', { sessionId: id, cwd }), { code: 'METHOD_NOT_ALLOWED' })
    } finally { await gateway.close() }
  })

  await t.test('read-only gateway returns current visible branch, does not expose tool output and blocks mutations', async () => {
    const { gateway, roots, list, call, history } = await start('read')
    try {
      const first = { ...message, uuid: randomUUID(), parentUuid: null }
      const answer = { ...first, type: 'assistant', uuid: randomUUID(), parentUuid: first.uuid, message: { role: 'assistant',
        content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'text', text: 'visible' }] } }
      const tool = { ...first, uuid: randomUUID(), parentUuid: answer.uuid, message: { role: 'user', content: [{ type: 'tool_result', content: 'private' }] } }
      await writeFile(transcript(id), [first, { ...first, uuid: randomUUID(), parentUuid: first.uuid }, answer, tool].map(json).join('\n'))
      assert.equal((await roots())[0].path, cwd)
      const { items } = await list()
      assert.equal(items.length, 1)
      assert.equal(items[0].claudeDesktop, true)
      assert.equal(items[0].conversationId, id)
      for (const value of [alias, org, account, profile]) assert.ok(!json(items).includes(value))
      const { events } = await history()
      assert.deepEqual(events.map((e: { text: string }) => e.text), ['first question', 'visible'])
      assert.equal(gateway.sessionOwners.size, 0)
      for (const [method, params] of [['session/new', { cwd }], ['session/load', { sessionId: id }],
        ['session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'no' }] }],
        ['dsh/selectPermission', { sessionId: id, preset: 'danger-full-access' }], ['dsh/directoryList', { path: cwd }]] as const) {
        await assert.rejects(call(method, params), { code: 'METHOD_NOT_ALLOWED' })
      }
      assert.throws(() => gateway.assertStreamable('phone', id), { code: 'METHOD_NOT_ALLOWED' })
      assert.equal(gateway.sessionOwners.size, 0)
      assert.throws(() => gateway.resolveUploadWorkspace('phone', 'claude:' + id), { code: 'METHOD_NOT_ALLOWED' })
      await assert.rejects(gateway.openToolStream('phone', id, 'claude'), { code: 'METHOD_NOT_ALLOWED' })
      await writeFile(transcript(id), json(message))
      assert.equal((await history()).events.length, 1)
      await rm(index())
      await assert.rejects(history(), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      await save()
    } finally { await gateway.close() }
  })

  for (const mode of ['text', 'acp'] as const) await t.test(`${mode} gateway refuses a changed Code branch or writer after load without acknowledging the draft`, async t => {
    const send = t.mock.fn(async () => assert.fail('unexpected ACP submission'))
    const { gateway, roots, call, frames } = await start(mode, send)
    const client = gateway.requireAcp('claude')
    const original = client.call.bind(client)
    const launch = t.mock.method(require('node:child_process'), 'execFile', () => assert.fail('unexpected CLI call'))
    const prompt = () => call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'unsent draft' }] })
    try {
      await roots()
      for (const [patch, code] of [
        [{ pendingRewind: rewind }, 'ACP_WORKSPACE_UNAVAILABLE'],
        [{ turnOpenAt: Date.now() }, 'session/writer-held'],
      ] as const) {
        await save()
        client.call = async (method: string, params: unknown) => {
          const result = await original(method, params)
          if (method === 'session/load') await writeFile(index(), json({ ...record, ...patch }))
          return result
        }
        await assert.rejects(prompt(), { code })
        assert.equal(launch.mock.callCount(), 0)
        assert.equal(send.mock.callCount(), 0)
        assert.equal(gateway.preparingPrompts.has(id), false)
        assert.equal(gateway.promptsInProgress.has(id), false)
        assert.equal(gateway.turnCatchUp.has(id), false)
        assert.deepEqual(frames, [], 'a preflight refusal is reported only by the RPC')
        assert.deepEqual(await call('xw/releaseClaudeInput', { sessionId: id }), { released: true })
      }
      if (mode === 'text') {
        await writeFile(index(), json({ ...record, pendingRewind: rewind }))
        await roots()
        assert.throws(() => gateway.assertStreamable('phone', id), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
        assert.throws(() => gateway.assertStreamable('phone', randomUUID()), { code: 'METHOD_NOT_ALLOWED' })
      }
    } finally {
      await gateway.close()
      await save()
    }
  })

  function gate() {
    let open!: () => void
    const waiting = new Promise<void>(resolve => { open = resolve })
    return { waiting, open }
  }

  // Pause the first prompt after load, inside the writer's final disk check.
  // A retry can run its own checks while this one is still suspended.
  function holdFinalCheck(client: InstanceType<typeof ClaudeWriters>) {
    const entered = gate(), resume = gate()
    const verify = client.desktop.verify.bind(client.desktop)
    let checks = 0
    client.desktop.verify = async (...args: unknown[]) => {
      const result = await verify(...args)
      if (++checks === 2) {
        entered.open()
        await resume.waiting
      }
      return result
    }
    return { entered: entered.waiting, resume: resume.open }
  }

  for (const change of ['disconnect', 'replace peer', 'disable backend'] as const) {
    await t.test(`no dispatch when the connection changes during the last check (${change})`, { timeout: 5000 }, async t => {
      const send = t.mock.fn(async () => assert.fail('unexpected ACP submission'))
      const { gateway, call, roots, frames } = await start('acp', send)
      await roots()
      const check = holdFinalCheck(gateway.requireAcp('claude'))
      try {
        const pending = call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'unsent' }] })
        await check.entered
        if (change === 'disconnect') gateway.dropPeer('phone')
        if (change === 'replace peer') gateway.peers.set('phone', { ...gateway.peers.get('phone') })
        if (change === 'disable backend') await gateway.reconfigure({ enabled: false, backends: [] })
        check.resume()
        await assert.rejects(pending, { code: change === 'disable backend' ? 'CURSOR_UNAVAILABLE' : 'ACP_CONNECTION_CLOSED' })
        assert.equal(send.mock.callCount(), 0)
        assert.deepEqual(frames, [])
        assert.ok(!gateway.preparingPrompts.has(id) && !gateway.promptsInProgress.has(id) && !gateway.turnCatchUp.has(id))
      } finally {
        check.resume()
        await gateway.close()
      }
    })
  }

  await t.test('cancelling the final check preserves an immediate retry and does not wait for its reply', { timeout: 5000 }, async t => {
    const reply = gate()
    const send = t.mock.fn(async (params: unknown) => {
      assert.deepEqual(params, { backend: 'claude', sessionId: id, prompt: [{ type: 'text', text: 'retry' }] })
      await reply.waiting
      return { stopReason: 'end_turn' }
    })
    const { gateway, call, roots, frames } = await start('acp', send)
    await roots()
    const check = holdFinalCheck(gateway.requireAcp('claude'))
    const prompt = (text: string) => call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text }] })
    const run = t.mock.method(gateway, 'runPromptInBackground')
    try {
      let acknowledged = false
      const first = prompt('cancelled').then((result: unknown) => { acknowledged = true; return result })
      await check.entered
      assert.equal(acknowledged, false)
      assert.deepEqual(await call('session/cancel', { sessionId: id }), { stopReason: 'cancelled' })
      assert.deepEqual(await prompt('retry'), { accepted: true, stopReason: 'in_progress' })
      const task = gateway.promptsInProgress.get(id), catchUp = gateway.turnCatchUp.get(id)
      assert.ok(task && catchUp && !gateway.preparingPrompts.has(id))
      check.resume()
      assert.deepEqual(await first, { accepted: false, stopReason: 'cancelled' })
      assert.equal(gateway.promptsInProgress.get(id), task)
      assert.equal(gateway.turnCatchUp.get(id), catchUp)
      assert.equal(send.mock.callCount(), 1)
      assert.equal(frames.length, 0)
      reply.open()
      await run.mock.calls.at(-1).result
      assert.deepEqual(frames.map(frame => frame.params.update.sessionUpdate), ['prompt_completed'])
      assert.ok(!gateway.promptsInProgress.has(id) && !gateway.turnCatchUp.has(id))
    } finally {
      check.resume()
      reply.open()
      await gateway.close()
    }
  })

  await t.test('an ACP dispatch error after acceptance emits exactly one failed turn', async t => {
    const { gateway, call, roots, frames } = await start('acp', () => { throw new Error('adapter failed') })
    const run = t.mock.method(gateway, 'runPromptInBackground')
    try {
      await roots()
      const receipt = await call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'accepted' }] })
      assert.equal(receipt.accepted, true)
      await run.mock.calls.at(-1).result
      assert.deepEqual(frames.map(frame => frame.params.update.sessionUpdate), ['prompt_failed'])
      assert.equal(gateway.promptsInProgress.has(id), false)
    } finally { await gateway.close() }
  })

  await t.test('text uses one verified CLI and cwd, passes no Host secrets and rejects active writers and changed mappings', async t => {
    const { gateway, roots, call, frames } = await start('text')
    const turns: string[] = []
    const prompt = () => call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: '--native text' }] })
    let done: Promise<void> | undefined
    const run = gateway.runPromptInBackground.bind(gateway)
    gateway.runPromptInBackground = (...args: unknown[]) => (done = run(...args))
    let resultId: string = id
    t.mock.method(require('node:child_process'), 'execFile', (file: string, args: string[], opts: { cwd: string; shell: boolean; env: NodeJS.ProcessEnv }, finish: (error: null, stdout: string) => void) => {
      assert.equal(file, join(root, 'fixture-cli'))
      assert.equal(opts.cwd, cwd)
      assert.equal(opts.shell, false)
      assert.equal(opts.env.DSH_SERVER_PASSWORD, undefined)
      assert.ok(args.includes('--safe-mode') && args.includes('--strict-mcp-config'))
      assert.equal(args[args.indexOf('--tools') + 1], '')
      assert.equal(args[args.indexOf('--resume') + 1], id)
      assert.ok(!args.includes('--allow-account-switch') && !args.includes('--native text'))
      return { stdin: { on() {}, end(data: string) {
        turns.push(data)
        queueMicrotask(() => finish(null, json({ session_id: resultId, type: 'result', subtype: 'success', result: 'same conversation' })))
      } } }
    })
    try {
      await roots()
      await assert.rejects(call('session/new', { cwd }), { code: 'METHOD_NOT_ALLOWED' })
      await mkdir(join(profile, 'sessions'))
      const marker = join(profile, 'sessions', `${process.pid}.json`)
      await writeFile(marker, json({ pid: process.pid, sessionId: id }))
      await assert.rejects(prompt(), { code: 'session/writer-held' })
      await rm(marker)
      await writeFile(index(), json({ ...record, isRunning: true }))
      await assert.rejects(prompt(), { code: 'session/writer-held' })
      await save()
      const client = gateway.requireAcp('claude')
      await client.call('session/load', { sessionId: id, cwd })
      await writeFile(index(), json({ ...record, recordKind: 'ccd', turnOpenAt: Date.now() }))
      await assert.rejects(client.call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'do not send' }] }),
        { code: 'session/writer-held' })
      assert.equal(turns.length, 0)
      for (const [state, patch] of pendingStates) {
        await save()
        await client.call('session/load', { sessionId: id, cwd })
        await writeFile(index(), json({ ...record, recordKind: 'ccd', ...patch }))
        await assert.rejects(client.call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: 'do not send' }] }),
          { code: 'ACP_WORKSPACE_UNAVAILABLE' }, state)
        assert.equal(turns.length, 0)
      }
      await save()
      await client.call('session/load', { sessionId: id, cwd })
      await writeFile(index(), json({ ...record, cwd: other }))
      await assert.rejects(client.call('session/prompt', { sessionId: id, prompt: [] }), { code: 'ACP_WORKSPACE_UNAVAILABLE' })
      assert.equal(turns.length, 0)
      await save()
      assert.equal((await prompt()).accepted, true)
      await done
      assert.deepEqual(turns, ['--native text'])
      assert.deepEqual(frames.map(frame => frame.params.update.sessionUpdate), ['agent_message_chunk', 'prompt_completed'])
      assert.deepEqual(await call('xw/releaseClaudeInput', { sessionId: id, forDesktop: true }), { released: true })
      resultId = randomUUID()
      await prompt(); await done
      assert.equal(frames.at(-1)?.params.update.sessionUpdate, 'prompt_failed')
    } finally { await gateway.close() }
  })
})
