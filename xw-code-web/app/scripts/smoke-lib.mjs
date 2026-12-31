/**
 * Offline smoke test for the transport layer's pure mappings and thin command
 * helpers.
 *
 * The wire/transport stack itself needs the real Server + Host (Relay + Noise
 * handshake); `npm run build` proves those vendored modules bundle for the
 * browser, and the Lead runs the browser E2E against the live Server. This
 * script covers the pure event/history/model/command mapping code without a
 * network (the `RemoteConnection.executeCommand` cases inject a fake alpha
 * client, so no transport is created).
 *
 * Run (Node >= 23.6; the TypeScript transform is needed because the vendored
 * sources use parameter properties):
 *   cd app
 *   node --disable-warning=ExperimentalWarning --experimental-transform-types scripts/smoke-lib.mjs
 */
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { mock } from 'node:test'

// `src/lib` imports siblings with `.js` specifiers; the browser build maps them
// to `.ts`, so the test needs the same mapping (see ts-resolve-hooks.mjs).
register(new URL('./ts-resolve-hooks.mjs', import.meta.url))

const lib = new URL('../src/lib/', import.meta.url)

const { CODEX_QUOTA_REFRESH_MS, codexAccountQuota, codexPlanWindow } = await import(new URL('account-quota.ts', lib))
const { foldHistory } = await import(new URL('fold-history.ts', lib))
const { sameSnapshot, warmHistoryBytes } = await import(new URL('history-memory.ts', lib))
const { waitForRelayCapacity } = await import(new URL('../vendor/webrtc/websocket-backpressure.ts', lib))
const { turnAnswers, turnTiming } = await import(new URL('turn-presentation.ts', lib))
const { currentTurnActivity } = await import(new URL('turn-activity.ts', lib))
const { codexQuestionHistory, codexQuestionReplies, encodeCodexQuestionReplies } = await import(new URL('codex-question-reply.ts', lib))
const { codexMessageText } = await import(new URL('../ui/codex-message-text.ts', lib))
const { HOST_RETRY_DELAYS, HostReconnect, connectionIssue } = await import(new URL('../ui/host-reconnect.ts', lib))
const { HostConnections } = await import(new URL('../ui/host-connections.ts', lib))
const { toReadableError, SignInRequiredError } = await import(new URL('errors.ts', lib))
const { ServerApi, ServerApiError } = await import(new URL('server-api.ts', lib))
const { CodexRemoteClient, codexUsageLimit, codexObservedState, createCodexTimelineState, projectCodexHistory, reduceCodexTimelineFrame } = await import(new URL('../vendor/client-core/codex-client.ts', lib))
const { MuxFrameMapper } = await import(new URL('events.ts', lib))
const { createdSessionInfo, toCodexModelOptions, toModelSelection, toSessionModels } = await import(new URL('session-models.ts', lib))
const { outgoingTurn, echoesPrompt, observeOutgoing, trimOutgoing, withOutgoingUser, reconcileOutgoingSnapshot } = await import(new URL('../ui/outgoing-turn.ts', lib))
const { noticeFields } = await import(new URL('message-fields.ts', lib))
const { foldHistoryStats, mergeSessionStats, sessionStatsFromHistory } = await import(new URL('history-stats.ts', lib))
const {
  acpEventsToMessages,
  acpHistoryEntries,
  acpSessionInfo,
  agentBackendsFromFeatures,
  agentCwdWorkspaceId,
  agentCwdWorkspacePath,
  codexCatalog,
  codexHistoryEntries,
  codexHistoryMessages,
  codexItemsToMessages,
  foldAgentHistory,
  mergeAgentCatalogs,
  sessionBackendFromId,
  splitAgentSessionId,
} = await import(new URL('agent-backends.ts', lib))
const {
  CHARS_PER_TOKEN,
  ROLE_OVERHEAD,
  composeContextBreakdown,
  estimateContent,
  estimateMessage,
  estimateStructuralBlock,
  estimateSystemMessage,
  estimateToolsTokens,
  foldSurfaceEstimate,
  priceSurfacePage,
  surfaceNodeForEvent,
} = await import(new URL('context-estimate.ts', lib))
const { executeHostCommand, normalizeCommandResult, validateCommandInput } = await import(new URL('commands.ts', lib))
const {
  DEEPSEEK_CONTEXT_WINDOW,
  codexSessionUsage,
  knownContextWindow,
  latestUsageContextTokens,
  readContextPressure,
  readModelContextWindow,
  readSessionStats,
  readTokenUsage,
  usageFromParts,
} = await import(new URL('usage.ts', lib))
const {
  MAX_FILE_READ_BYTES,
  MAX_HOST_FILE_READ_BYTES,
  buildListDirArgs,
  buildReadFileArgs,
  executeHostFileRead,
  executeHostListDir,
  normalizeWorkspaceDirPath,
  parseHostFileRead,
  parseWorkspaceEntries,
  validateListDirInput,
  validateReadFileInput,
} = await import(new URL('host-files.ts', lib))
const { RemoteConnection } = await import(new URL('connection.ts', lib))
const { buildSessionGroups, directoryPage, matchingCatalogs, reconcileSessionActivity, replaceCatalogSource } = await import(new URL('../ui/session-groups.ts', lib))
const { SessionActivity, sessionActivityKey } = await import(new URL('../ui/session-activity.ts', lib))
const { buildComposerStats } = await import(new URL('../ui/usage.ts', lib))
const { SessionHistoryCache } = await import(new URL('../ui/session-history-cache.ts', lib))
const { RemoteGatewayError } = await import('@dsh-remote/client-core')

const results = []
const { readBookmarks, readLoginAccounts, rememberLoginAccount, changeBookmark } = await import(new URL('../ui/login-history.ts', lib))
check('priority projects never stall pagination and a long session list keeps its active item', () => {
  const groups = Array.from({ length: 100 }, (_, i) => i)
  const pinned = id => id < 48 || id === 99
  assert.deepEqual(directoryPage(groups, 24, pinned), [...groups.slice(0, 72), 99])
  assert.deepEqual(directoryPage(groups, 48, pinned), [...groups.slice(0, 96), 99])
  assert.deepEqual(directoryPage(groups, 72, pinned), groups)
  const matches = Array.from({ length: 8000 }, (_, i) => i)
  assert.deepEqual(directoryPage(matches, 60, i => i === 7999), [...matches.slice(0, 60), 7999])
  assert.equal(directoryPage(matches, 120, () => false).length, 120)
})

check('unchanged multi-source catalogs retain their rows without serializing the whole directory', () => {
  const first = { sessionId: 'a', title: 'one' }
  const second = { backend: 'codex', sessionId: 'b', meta: { running: true, tools: ['edit', 'read'] } }
  const rows = [first, second]
  const clone = structuredClone(second)
  assert.equal(replaceCatalogSource(rows, 'codex', [clone]), rows)
  assert.equal(replaceCatalogSource(rows, 'harness', [{ ...first }]), rows)
  assert.equal(replaceCatalogSource(rows, 'claude', []), rows)
  clone.meta.tools.reverse()
  assert.deepEqual(replaceCatalogSource(rows, 'codex', [clone]), [first, clone])
  assert.deepEqual(replaceCatalogSource(rows, 'codex', []), [first])
  assert.deepEqual(replaceCatalogSource(rows, 'codex', [clone, second]), [first, clone, second])
  assert.deepEqual(replaceCatalogSource([first, second, clone], 'codex', [second]), rows)
})

check('login suggestions reuse bookmarks and remember only email hints for the matching server', () => {
  const first = 'https://one.test'
  const second = 'https://one.test:8443'
  const values = new Map([['xw.serverBookmarks.v1', JSON.stringify([first + '/', first, 'https://user:secret@host.test'])]])
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key),
  } })
  globalThis.window = new EventTarget()
  try {
    assert.deepEqual(readBookmarks(), [first])
    const remember = (serverUrl, account) => rememberLoginAccount({serverUrl, account, password: 'private-password'})
    remember(first, 'reader@one.test')
    remember(first, 'admin@one.test')
    remember(second, 'reader@two.test')
    remember(first + '/', 'reader@one.test')
    assert.deepEqual(readBookmarks(), [second, first])
    assert.deepEqual(readLoginAccounts(first.toUpperCase()), ['reader@one.test', 'admin@one.test'])
    assert.deepEqual(readLoginAccounts(second), ['reader@two.test'])
    assert.deepEqual(readLoginAccounts('http://one.test'), [])
    assert.doesNotMatch([...values.values()].join(''), /private-password/)
    changeBookmark(first, false)
    changeBookmark(first, true)
    assert.deepEqual(readLoginAccounts(first), [])
    assert.deepEqual(readLoginAccounts(second), ['reader@two.test'])
  } finally {
    delete globalThis.window
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else delete globalThis.localStorage
  }
})
await checkAsync('rejected saved logins request new credentials; network and origin failures keep the login', async () => {
  const { createRemoteClient } = await import(new URL('index.ts', lib))
  const { clearLocalSession, generateDeviceIdentity, loadCredentials, loadIdentity, saveIdentity, saveCredentials } =
    await import(new URL('identity.ts', lib))
  const nativeFetch = globalThis.fetch
  const serverUrl = 'https://reauth.example.test'
  const account = 'previous@example.test'
  const pair = { accessToken: 'old-access-token-for-test', accessTokenExpiresAt: Date.now() + 3600000,
    refreshToken: 'old-refresh-token-for-test', refreshTokenExpiresAt: Date.now() + 7200000 }
  try {
    for (const [status, code, reauthenticate] of [[401, 'AUTH_INVALID', true], [404, 'DEVICE_NOT_FOUND', true],
      [403, 'DEVICE_REVOKED', true], [503, 'INTERNAL_ERROR', false], [403, 'AUTH_INVALID', false]]) {
      const device = generateDeviceIdentity('test browser')
      saveIdentity(device)
      saveCredentials({ ...pair, deviceId: device.deviceId, account, serverUrl })
      const client = createRemoteClient()
      const invalidated = []
      client.onState((_state, error) => { if (error instanceof SignInRequiredError) invalidated.push(error.previousAccount) })
      await client.restore()
      const calls = []
      globalThis.fetch = async url => {
        const endpoint = new URL(url).pathname
        calls.push(endpoint)
        if (endpoint === '/api/v1/devices' && !(code === 'AUTH_INVALID' && status === 403)) {
          return Response.json({ error: { code: 'AUTH_INVALID' } }, { status: 401 })
        }
        return Response.json({ error: { code } }, { status })
      }
      await assert.rejects(client.listHosts())
      const originRejected = status === 403 && code === 'AUTH_INVALID'
      assert.deepEqual(calls, originRejected ? ['/api/v1/devices'] : ['/api/v1/devices', '/api/v1/auth/refresh'])
      assert.deepEqual(invalidated, reauthenticate ? [{ account, serverUrl }] : [])
      assert.equal(Boolean(loadCredentials()), !reauthenticate)
      assert.equal(Boolean(client.getAccount()), !reauthenticate)
      assert.equal(loadIdentity().deviceId, device.deviceId)
      if (reauthenticate) {
        const nextAccount = 'updated@example.test'
        const enrolled = []
        globalThis.fetch = async (url, init) => {
          if (new URL(url).pathname === '/api/v1/auth/login') {
            assert.equal(JSON.parse(init.body).email, nextAccount)
            return Response.json({ account: nextAccount, token: 'owner-test-token' })
          }
          assert.equal(init.headers.Authorization, 'Bearer owner-test-token')
          const deviceId = JSON.parse(init.body).device.deviceId
          enrolled.push(deviceId)
          if (code === 'DEVICE_REVOKED' && deviceId === device.deviceId) return Response.json({ error: { code } }, { status: 403 })
          return Response.json(pair)
        }
        await client.login({ serverUrl, email: nextAccount, password: 'fixture-password' })
        assert.equal(client.getAccount().account, nextAccount)
        assert.equal(enrolled[0], device.deviceId)
        assert.equal(enrolled.length, code === 'DEVICE_REVOKED' ? 2 : 1)
        assert.equal(loadIdentity().deviceId, enrolled.at(-1))
      }
      client.dispose()
    }
  } finally {
    globalThis.fetch = nativeFetch
    clearLocalSession()
  }
})
check('history previews survive reopening, exclude payloads, expire and invalidate other tabs on logout', () => {
  const data = new Map()
  const storage = {
    get length() { return data.size }, key: i => [...data.keys()][i],
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
  }
  const account = { serverUrl: 'https://a.test', account: 'reader' }
  const cache = new SessionHistoryCache(account, false, storage)
  const otherTab = new SessionHistoryCache(account, false, storage)
  const clock = Date.now()
  const messages = [
    { id: 'u1', role: 'user', text: 'question', attachments: [{ name: 'private.jpg', uri: 'data:image/jpeg;base64,secret' }] },
    { id: 't1', role: 'tool', text: 'tool', toolInput: 'secret', toolOutput: 'private result' },
    { id: 'a1', role: 'assistant', text: 'answer', reasoning: 'private reasoning' },
  ]
  const write = (id, stamp) => cache.write('hostA', id, messages, stamp)
  write('old', clock - 8 * 86400000)
  assert.deepEqual(otherTab.read('hostA', 'old'), [])
  for (let i = 0; i < 13; i++) write('s' + i, clock + i)
  assert.deepEqual(otherTab.read('hostA', 's0'), [])
  assert.equal(data.size, 12)
  write('codex:main', clock + 14)
  assert.deepEqual(cache.readFull('hostA', 'codex:main'), messages)
  assert.equal(otherTab.readFull('hostA', 'codex:main'), undefined)
  assert.equal(cache.readFull('hostB', 'codex:main'), undefined)
  assert.deepEqual(otherTab.read('hostA', 'codex:main').map(m => m.text), ['question', 'answer'])
  assert.doesNotMatch([...data.values()].join(''), /private|secret/)
  assert.deepEqual(otherTab.read('hostB', 'codex:main'), [])
  assert.deepEqual(otherTab.read('hostA', 'main'), [])
  for (const other of [new SessionHistoryCache({...account, account: 'second'}, false, storage),
    new SessionHistoryCache({...account, serverUrl: 'https://b.test'}, false, storage),
    new SessionHistoryCache(account, true, storage)]) {
    assert.deepEqual(other.read('hostA', 'codex:main'), [])
  }
  cache.write('hostA', 'codex:main', [], clock + 15)
  write('codex:main', clock + 13)
  assert.deepEqual(cache.readFull('hostA', 'codex:main'), [])
  assert.deepEqual(otherTab.read('hostA', 'codex:main'), [])
  otherTab.write('hostB', 'other', messages, clock)
  cache.clear()
  assert.equal(otherTab.isCurrent(), false)
  assert.equal(otherTab.readFull('hostB', 'other'), undefined)
  otherTab.write('hostA', 'codex:main', messages, clock + 16)
  assert.deepEqual(new SessionHistoryCache(account, false, storage).read('hostA', 'codex:main'), [])
})
check('legacy DSH previews reopen without runtime context and keep the real file question and answer', () => {
  const rows = [
    { id: 'question', role: 'user', text: '@example.csv\n\nSummarize the rows.' },
    { id: 'context', role: 'user', text: '<system-reminder>\nThe following information describes your current session:\n\nCurrent working directory: "/example".\n</system-reminder>' },
    { id: 'truncated', role: 'user', text: '<system-reminder>\nThe following information describes your current session:\n…' },
    { id: 'answer', role: 'assistant', text: 'Here are the totals.' },
  ]
  const legacy = Date.now() + '\n' + JSON.stringify(rows)
  let value = legacy
  const storage = { getItem: key => key.startsWith('remote.history.') ? value : null,
    setItem: (_key, next) => { value = next }, removeItem: () => { value = null } }
  const cache = new SessionHistoryCache({ account: 'test', serverUrl: 'https://test.invalid' }, false, storage)
  assert.deepEqual(cache.read('host', 'codex:test'), rows)
  assert.equal(value, legacy)
  const expected = [rows[0], rows[3]]
  assert.deepEqual(cache.read('host', 'dsh-session'), expected)
  assert.ok(!value.includes('system-reminder'))
  assert.deepEqual(cache.read('host', 'dsh-session'), expected)
  // A current Host can identify a literal quotation as human input. Reading a
  // fresh cache must preserve that distinction even when the Host is offline.
  const quotation = { ...rows[1], id: 'user-quotation' }
  cache.write('host', 'dsh-session', [quotation], Date.now() + 1)
  const reopened = new SessionHistoryCache({ account: 'test', serverUrl: 'https://test.invalid' }, false, storage)
  assert.deepEqual(reopened.read('host', 'dsh-session'), [quotation])
})
check('passive pages preserve matching full history and cannot overwrite a newer foreground response', () => {
  const cache = new SessionHistoryCache({serverUrl:'https://test.invalid', account:'preview-test'}, true, undefined)
  const now = Date.now()
  const history = [{id:'t', role:'tool', text:'live tool output'}, {id:'a', role:'assistant', text:'first reply'}]
  cache.write('host', 's', history, now)
  cache.writePreview('host', 's', [history[1]], now + 1)
  assert.deepEqual(cache.readFull('host', 's'), history)
  const next = {id:'b', role:'assistant', text:'second reply', codexAsyncQuestions:[{id:'stale'}]}
  cache.writePreview('host', 's', [next], now + 2)
  assert.equal(cache.readFull('host', 's'), undefined)
  assert.deepEqual(cache.read('host', 's'), [{id:'b', role:'assistant', text:'second reply'}])
  cache.write('host', 's', history, now + 3)
  cache.writePreview('host', 's', [next], now + 2)
  assert.deepEqual(cache.readFull('host', 's'), history)
  cache.forget('host', 's')
  assert.deepEqual(cache.read('host', 's'), [])
})
check('matching passive previews advance the full snapshot watermark before delayed writes arrive', () => {
  const cache = new SessionHistoryCache({serverUrl:'https://test.invalid', account:'preview-order'}, true, undefined)
  const now = Date.now()
  const history = [{id:'tool', role:'tool', text:'finished'}, {id:'reply', role:'assistant', text:'latest reply'}]
  cache.write('host', 's', history, now)
  cache.writePreview('host', 's', [history[1]], now + 2)
  cache.writePreview('host', 's', [{...history[1], text:'older reply'}], now + 1)
  assert.deepEqual(cache.readFull('host', 's'), history)
  cache.write('host', 's', [{...history[1], text:'late foreground snapshot'}], now + 1)
  assert.deepEqual(cache.readFull('host', 's'), history)
  cache.writePreview('host', 's', [{...history[1], text:'next reply'}], now + 3)
  assert.equal(cache.readFull('host', 's'), undefined)
  assert.equal(cache.read('host', 's')[0].text, 'next reply')
})
check('unread uses host revisions for background completions and preserves active reading and cache baselines', () => {
  const activity = new SessionActivity(undefined, false)
  const base = {sessionId:'codex:a', title:'A', updatedAt:Date.now() - 5000, historyRevision:'1'}
  const id = sessionActivityKey('host', base.sessionId)
  activity.observeCatalog('host', 'codex', [base])
  assert.equal(activity.snapshot().size, 0)
  activity.observeCatalog('host', 'codex', [{...base, historyRevision:'2'}])
  assert.deepEqual([...activity.snapshot()], [id])
  activity.read('host', base.sessionId, {...base, historyRevision:'2'})
  activity.read('host', base.sessionId, {...base, historyRevision:'3'})
  activity.observeCatalog('host', 'codex', [{...base, historyRevision:'3'}])
  assert.equal(activity.snapshot().size, 0)
  activity.observeCatalog('second', 'codex', [base], [], base.updatedAt - 2000)
  assert.deepEqual([...activity.snapshot()], [sessionActivityKey('second', base.sessionId)])
  activity.forgetHost('second')
  assert.equal(activity.snapshot().size, 0)
})
check('read positions ignore a delayed directory, timestamp touches and temporary omissions, not the next reply', () => {
  const activity = new SessionActivity(undefined, false)
  const sessionId = 'codex:example'
  const row = (historyRevision, updatedAt) => ({ sessionId, title: 'Test', historyRevision, updatedAt })
  const catalog = (...rows) => activity.observeCatalog('host', 'codex', rows)
  activity.bindHost('host', 'pair-one')
  catalog(row('a', 1))
  activity.observe('host', sessionId, true, false)
  activity.observe('host', sessionId, false, false)
  assert.equal(activity.snapshot().size, 1)
  activity.read('host', sessionId, row('b', 2))
  catalog(row('b', 2))
  catalog(row('b', 3))
  catalog()
  catalog(row('b', 4))
  assert.equal(activity.snapshot().size, 0)
  catalog(row('c', 4))
  assert.equal(activity.snapshot().size, 1)
  activity.read('host', sessionId, row('c', 4))
  catalog(row('c', 5))
  assert.equal(activity.snapshot().size, 0)
  activity.bindHost('host', 'pair-two')
  catalog(row('a', 1))
  catalog(row('c', 5))
  assert.equal(activity.snapshot().size, 1, 'another pairing can reuse the same cursor')
})
check('numeric read positions cover intermediate catalogs and older snapshots cannot consume a newer reply', () => {
  for (const [source, sessionId] of [['codex', 'codex:t'], ['harness', 'h']]) {
    const activity = new SessionActivity(undefined, false)
    const row = n => ({sessionId, title:'Chat', updatedAt:n, historyRevision:String(n)})
    const catalog = n => activity.observeCatalog('host', source, [row(n)])
    catalog(10)
    activity.read('host', sessionId, row(12))
    catalog(11)
    catalog(12)
    assert.equal(activity.snapshot().size, 0)
    catalog(13)
    activity.read('host', sessionId, row(12))
    assert.equal(activity.snapshot().size, 1)
    activity.read('host', sessionId, row(13))
    assert.equal(activity.snapshot().size, 0)
  }
})
check('a focus or idle callback cannot acknowledge a newer timestamp-only directory', () => {
  const activity = new SessionActivity(undefined, false)
  const row = {sessionId:'codex:legacy', title:'Example', updatedAt:100}
  const catalog = stamp => activity.observeCatalog('h', 'codex', [{ ...row, updatedAt: stamp }])
  const position = () => activity.catalogPosition('h', 'codex', row.sessionId)
  catalog(100)
  const opening = position()
  activity.observe('h', row.sessionId, true, true)
  catalog(101)
  activity.observe('h', row.sessionId, false, true)
  activity.read('h', row.sessionId, opening)
  assert.equal(activity.snapshot().size, 1)
  activity.read('h', row.sessionId, position())
  assert.equal(activity.snapshot().size, 0)
})
check('old Hosts keep timestamp-based unread detection when a read row disappears temporarily', () => {
  const activity = new SessionActivity(undefined, false)
  const sessionId = 'old'
  const row = { sessionId, title: 'Older host', updatedAt: 100 }
  const catalog = (...rows) => activity.observeCatalog('host', 'harness', rows)
  catalog({ ...row, updatedAt: 99 })
  catalog(row)
  assert.equal(activity.snapshot().size, 1)
  activity.read('host', sessionId, row)
  catalog()
  catalog(row)
  assert.equal(activity.snapshot().size, 0)
  catalog({ ...row, updatedAt: 101 })
  assert.equal(activity.snapshot().size, 1)
})
check('reconnecting keeps badges, replacing one pairing clears only its running state, unread and baseline', () => {
  const original = globalThis.sessionStorage
  const data = new Map()
  globalThis.sessionStorage = {
    getItem: key => data.get(key), setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key),
  }
  try {
    const create = () => new SessionActivity({serverUrl:'https://example.test', account:'reader'}, false)
    const activity = create()
    for (const host of ['studio', 'office']) {
      activity.bindHost(host, host + '-original')
      activity.observe(host, 'codex:same', true, false)
      activity.observe(host, 'codex:same', false, false)
      activity.observe(host, 'dsh', true, false)
    }
    const reopened = create()
    reopened.bindHost('studio', 'studio-original')
    assert.equal(reopened.snapshot().size, 2)
    reopened.observeCatalog('studio', 'codex', [{sessionId:'codex:old', title:'A'}])
    reopened.bindHost('studio', 'studio-new')
    reopened.observeCatalog('studio', 'codex', [{sessionId:'codex:new', title:'B'}])
    reopened.observe('studio', 'dsh', false, false)
    assert.deepEqual([...reopened.snapshot()], [sessionActivityKey('office', 'codex:same')])
    assert.deepEqual([...create().snapshot()], [...reopened.snapshot()])
  } finally {
    if (original === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = original
  }
})
check('warm history keeps recent complete transcripts within a memory budget and drops expired actions', () => {
  const cache = new SessionHistoryCache({ serverUrl: 'https://a.test', account: 'reader' }, true, undefined)
  const now = Date.now()
  const rows = [{ id: 'request', role: 'notice', text: 'Action', claudePermission: { handle: 'old', canAllow: true } }]
  for (let i = 0; i < 6; i++) cache.write('host', String(i), rows, now)
  const warm = cache.readFull('host', '0')
  assert.equal(warm[0].text, 'Action')
  assert.equal(warm[0].claudePermission, undefined)
  assert.equal(rows[0].claudePermission.handle, 'old')
  cache.write('host', '6', rows, now)
  assert.equal(cache.readFull('host', '1'), undefined)
  assert.deepEqual(cache.readFull('host', '0'), warm)
  cache.write('host', '6', [{ id: 'image', text: '', role: 'user', attachments: [{ name: 'large.png', uri: 'x'.repeat(3 * 1024 * 1024) }] }], now + 1)
  assert.equal(cache.readFull('host', '6'), undefined)
  cache.forget('host', '0')
  assert.equal(cache.readFull('host', '0'), undefined)
  cache.write('host', 'empty', [], now)
  assert.deepEqual(cache.readFull('host', 'empty'), [])
})
check('warm sessions share one memory budget and oversized rows fall back to an inert preview', () => {
  const cache = new SessionHistoryCache({ serverUrl: 'https://a.test', account: 'reader' }, true)
  const now = Date.now()
  const row = { id: 'one', role: 'user', text: 'x'.repeat(300 * 1024) }
  cache.write('host', 'first', [row], now)
  cache.write('host', 'second', [{ ...row, text: 'y'.repeat(row.text.length) }], now)
  assert.equal(cache.readFull('host', 'first'), undefined)
  assert.equal(cache.readFull('host', 'second')[0].text.length, row.text.length)
  cache.write('host', 'image', [{ ...row, attachments: [{ uri: 'x'.repeat(1024 * 1024) }] }], now)
  assert.equal(cache.readFull('host', 'image'), undefined)
  const [preview] = cache.read('host', 'image')
  assert.equal(preview.text, 'x'.repeat(8192) + '…')
  assert.equal(preview.attachments, undefined)
  assert.equal(cache.readFull('host', 'second').length, 1)
})
check('history polling detects nested edits without serializing entire transcripts', () => {
  const messages = [{ id: 'a', role: 'user', text: 'hi', attachments: [{ uri: 'long', name: 'image' }] }]
  const copy = structuredClone(messages)
  assert.ok(sameSnapshot(messages, copy))
  copy[0].attachments[0].name = 'new'
  assert.equal(sameSnapshot(messages, copy), false)
  assert.equal(sameSnapshot(messages, []), false)
})
function check(name, run) {
  try {
    run()
    results.push(`ok ${results.length + 1}: ${name}`)
  } catch (error) {
    results.push(`FAIL ${results.length + 1}: ${name} -> ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function checkAsync(name, run) {
  try {
    await run()
    results.push(`ok ${results.length + 1}: ${name}`)
  } catch (error) {
    results.push(`FAIL ${results.length + 1}: ${name} -> ${error instanceof Error ? error.message : String(error)}`)
  }
}

await checkAsync('local dates initialize on demand, reuse a formatter per batch and follow time zone changes', async () => {
  const original = Intl.DateTimeFormat
  const priorZone = process.env.TZ
  let created = 0
  try {
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) { created++; return new target(...args) },
    })
    const format = await import(new URL('../ui/format.ts?time-test', lib))
    assert.equal(created, 0)
    for (const [index, zone] of ['Asia/Shanghai', 'America/New_York'].entries()) {
      process.env.TZ = zone
      const session = new original('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
      const quota = new original('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      for (const date of [new Date('2026-01-01T16:00:03Z'), new Date('2026-07-20T11:30:01Z')]) {
        assert.equal(format.formatMessageClock(date), date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }))
        assert.equal(format.formatMessageTimestamp(date), date.toLocaleString('zh-CN'))
        assert.equal(format.formatSessionTimestamp(date), session.format(date))
        assert.equal(format.formatQuotaReset(date.getTime()), quota.format(date))
      }
      assert.equal(created, (index + 1) * 4)
      await Promise.resolve()
    }
  } finally {
    Intl.DateTimeFormat = original
    if (priorZone === undefined) delete process.env.TZ
    else process.env.TZ = priorZone
  }
})

const { PromptDrafts, draftHostScope } = await import(new URL('../ui/prompt-draft.ts', lib))
const { hasHarnessAgent } = await import(new URL('harness-input.ts', lib))
check('DSH fork only takes the chosen draft into a distinct empty branch', () => {
  const drafts = new PromptDrafts()
  const host = { deviceId:'A', membershipId:'a', identityKey:'1' }
  const scope = draftHostScope(host)
  drafts.bindHost(host.deviceId, scope)
  const draft = drafts.get(scope, 'original')
  const target = drafts.get(scope, 'fork')
  const prepare = () => drafts.prepareFork(host, 'original')
  const image = { name:'note.png', mediaType:'image/png', data:'AA==' }
  draft.update({text:'first', images:[image]})
  for (const id of ['original', '', ' ']) assert.throws(() => prepare()(id), /未返回新的分支/)
  assert.equal(drafts.get(scope, 'original'), draft)
  const stale = prepare()
  draft.update({text:'second'})
  assert.throws(() => stale('fork'), /未移动草稿/)
  for (const field of ['reading', 'sending']) {
    const move = prepare()
    draft.update({[field]:true})
    assert.throws(prepare, /正在处理/)
    assert.throws(() => move('fork'), /未移动草稿/)
    draft.update({[field]:false})
  }
  for (const content of [{text:'other'}, {images:[image]}, {reading:true}, {sending:true}]) {
    const move = prepare()
    const previous = target.snapshot()
    target.update(content)
    assert.throws(() => move('fork'), /目标分支已有草稿/)
    assert.deepEqual(drafts.get(scope, 'fork').snapshot(), {...previous, ...content})
    assert.equal(drafts.get(scope, 'original').snapshot().text, 'second')
    target.update(previous)
  }
  prepare()('fork')
  assert.equal(drafts.get(scope, 'fork').snapshot().text, 'second')
  assert.deepEqual(drafts.get(scope, 'fork').snapshot().images, [image])
  assert.equal(drafts.get(scope, 'original').snapshot().text, '')
})
check('DSH handoff preserves both drafts on conflict and aborts if the draft or pairing changes', () => {
  const drafts = new PromptDrafts()
  const from = { deviceId: 'A', membershipId: 'a', identityKey: '1' }
  const to = { deviceId: 'B', membershipId: 'b', identityKey: '2' }
  drafts.bindHost('A', draftHostScope(from))
  drafts.bindHost('B', draftHostScope(to))
  const current = drafts.get(draftHostScope(from), 's')
  const target = drafts.get(draftHostScope(to), 's')
  const prepare = () => drafts.prepareHandoff(from, to, 's')
  const image = { name: 'note.png', mediaType: 'image/png', data: 'AA==' }
  current.update({ text: 'one', images: [image] })
  const stale = prepare()
  current.update({ text: 'two' })
  assert.throws(stale, /变化/)
  for (const occupied of [{ text: 'other' }, { images: [image] }, { sending: true }, { reading: true }]) {
    const transfer = prepare()
    const initial = target.snapshot()
    target.update(occupied)
    assert.throws(transfer, /目标主机已有草稿/)
    assert.deepEqual(target.snapshot(), { ...initial, ...occupied })
    assert.equal(current.snapshot().text, 'two')
    target.update(initial)
  }
  prepare()()
  assert.equal(current.snapshot().text, '')
  assert.deepEqual(current.snapshot().images, [])
  assert.equal(target.snapshot().text, 'two')
  assert.deepEqual(target.snapshot().images, [image])
  current.update({ text: 'three' })
  target.update({ text: '', images: [] })
  const repaired = prepare()
  drafts.bindHost('A', 'replacement')
  assert.throws(repaired, /变化/)
  assert.equal(target.snapshot().text, '')
})
check('Claude drafts follow a new session into Code only in the original project and worktree', () => {
  const drafts = new PromptDrafts()
  const session = { backend: 'claude', sessionId: 'claude:native', workspaceId: 'w', cwd: '/project' }
  drafts.bindHost('device', 'host')
  drafts.get('host').update({ text: 'from start screen' })
  drafts.moveToSession('host', undefined, session)
  const code = { ...session, claudeDesktop: true }
  assert.equal(drafts.get('host').snapshot().text, '')
  assert.equal(drafts.get('host', code).snapshot().text, 'from start screen')
  for (const row of [{ ...code, cwd: '/other' }, { ...code, workspaceId: 'other' }]) {
    assert.equal(drafts.get('host', row).snapshot().text, '')
    drafts.get('host', row).update({ text: 'other draft' })
  }
  assert.equal(drafts.get('host', session).snapshot().text, 'from start screen')
  drafts.forgetHost('device')
  assert.equal(drafts.get('host', code).snapshot().text, '')
})

check('switching servers tracks unsent content across hosts, sessions and attachment reads', () => {
  const drafts = new PromptDrafts()
  const transitions = []
  const unwatch = drafts.watchPending(pending => transitions.push(pending))
  const first = drafts.get('host-A', 'thread-1')
  const second = drafts.get('host-B', 'thread-2')
  first.update({ text: 'draft' })
  second.update({ reading: true })
  first.update({ text: '' })
  drafts.moveToSession('host-B', 'thread-2', 'branch')
  second.update({ reading: false, images: [{ name: 'test.png', mediaType: 'image/png', data: 'AA==' }] })
  second.update({ images: [] })
  assert.deepEqual(transitions, [false, true, false])
  unwatch()
  first.update({ text: 'previous account' })
  assert.deepEqual(transitions, [false, true, false])
})

check('re-pairing or removing a host retires only its drafts from the desktop pending signal', () => {
  const drafts = new PromptDrafts()
  const transitions = []
  drafts.watchPending(pending => transitions.push(pending))
  drafts.bindHost('A', 'first')
  const old = drafts.get('first', 'thread')
  old.update({ text: 'first draft' })
  drafts.moveToSession('first', 'thread', 'branch')
  drafts.bindHost('B', 'second')
  const other = drafts.get('second', 'thread')
  other.update({ text: 'keep me' })
  drafts.bindHost('A', 'first')
  assert.equal(drafts.get('first', 'branch').snapshot().text, 'first draft')
  drafts.bindHost('A', 'replacement')
  assert.equal(drafts.get('replacement', 'branch').snapshot().text, '')
  assert.equal(drafts.get('second', 'thread').snapshot().text, 'keep me')
  assert.deepEqual(transitions, [false, true])
  other.update({ text: '' })
  assert.deepEqual(transitions, [false, true, false])
  old.update({ reading: true })
  assert.deepEqual(transitions, [false, true, false])
  other.update({ sending: true })
  drafts.forgetHost('B')
  assert.deepEqual(transitions, [false, true, false, true, false])
})

const history = [
  { event: { type: 'user/message', seq: 1, time: 1000, data: { message: { content: [{ type: 'text', text: 'hello' }] } } } },
  { event: { type: 'assistant/chunk', seq: 2, time: 1100, data: { chunk: { type: 'text-delta', text: 'Hel' } } } },
  { event: { type: 'assistant/chunk', seq: 3, time: 1200, data: { chunk: { type: 'reasoning-delta', text: 'thinking' } } } },
  { event: { type: 'assistant/chunk', seq: 4, time: 1300, data: { chunk: { type: 'text-delta', text: 'lo' } } } },
  { event: { type: 'tool/call', seq: 5, time: 1400, data: { callId: 'c1', name: 'shell' } }, view: { for: 'call', view: { title: 'Run shell', kind: 'exec', description: 'ls' } } },
  { event: { type: 'tool/result', seq: 6, time: 1500, data: { callId: 'c1' }, view: { for: 'result', view: { title: 'Run shell' } } } },
  { event: { type: 'assistant/message', seq: 7, time: 1600, data: { message: { content: [{ type: 'text', text: 'Hello done' }] } } } },
]

check('Codex user bubbles decode prose entities once and preserve code and escaped literals', () => {
  const code = ['`&#x20;`', '~~~html', '&lt;img&gt;', '~~~'].join('\n')
  assert.equal(codexMessageText('提示&#x20;\n未打开 &amp; &#128077;\n' + code),
    '提示 \n未打开 & 👍\n' + code)
  assert.equal(codexMessageText('\\&nbsp; &amp;lt; &lt;tag&gt;'), '\\&nbsp; &lt; <tag>')
})

check('foldHistory produces user/assistant/tool rows with stable ids', () => {
  const messages = foldHistory(history, 's1')
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'tool', 'assistant'])
  assert.equal(messages[0].text, 'hello')
  // text-delta and reasoning-delta accumulate into separate fields.
  assert.equal(messages[1].text, 'Hello')
  assert.equal(messages[1].reasoning, 'thinking')
  assert.equal(messages[2].text, 'Run shell')
  assert.equal(messages[2].toolState, 'completed')
  assert.equal(messages[2].toolCallId, 'c1')
  assert.equal(messages[2].toolOutput, undefined)
  assert.equal(messages[3].text, 'Hello done')
  assert.deepEqual(messages.map(m => m.id), ['s1:e1', 's1:s2', 's1:t5', 's1:e7'])
  assert.equal(messages[1].createdAt, 1100)
  assert.equal(messages[1].completedAt, 1300)
  assert.equal(messages[2].toolKind, 'exec')
  assert.equal(messages[2].toolDetail, 'ls')
})

check('foldHistory keeps reasoning-only chunk runs as text=\'\' assistant rows', () => {
  const messages = foldHistory([
    { event: { type: 'assistant/chunk', seq: 1, time: 10, data: { chunk: { type: 'reasoning-delta', text: 'think ' } } } },
    { event: { type: 'assistant/chunk', seq: 2, time: 20, data: { chunk: { type: 'reasoning-delta', text: 'hard' } } } },
    { event: { type: 'assistant/chunk', seq: 3, time: 30, data: { chunk: { type: 'text-delta', text: 'answer' } } } },
  ], 's1')
  assert.deepEqual(messages, [{
    id: 's1:s1',
    role: 'assistant',
    text: 'answer',
    reasoning: 'think hard',
    createdAt: 10,
    completedAt: 30,
  }])
  const onlyReasoning = foldHistory([
    { event: { type: 'assistant/chunk', seq: 9, time: 90, data: { chunk: { type: 'reasoning-delta', text: 'only thinking' } } } },
  ], 's1')
  assert.deepEqual(onlyReasoning, [{ id: 's1:s9', role: 'assistant', text: '', reasoning: 'only thinking', createdAt: 90, completedAt: 90 }])
})

check('foldHistory extracts reasoning blocks and tool card/input/output/error', () => {
  const messages = foldHistory([
    {
      event: {
        type: 'assistant/message',
        seq: 1,
        time: 10,
        data: {
          message: {
            content: [
              { type: 'reasoning', text: 'why' },
              { type: 'text', text: 'answer' },
            ],
          },
        },
      },
    },
    {
      event: { type: 'tool/call', seq: 2, time: 20, data: { callId: 'x', name: 'shell', arguments: { cmd: 'ls', env: [] } } },
      view: { for: 'call', view: { title: 'Run shell', kind: 'exec', card: 'terminal', description: 'list files' } },
    },
    {
      event: { type: 'tool/result', seq: 3, time: 30, data: { callId: 'x', message: { content: [{ type: 'tool-result', content: [{ type: 'text', text: 'a.txt' }] }] } } },
      view: { for: 'result', view: { title: 'Run shell', card: 'terminal' } },
    },
    {
      event: { type: 'tool/call', seq: 4, time: 40, data: { callId: 'y', name: 'read' } },
    },
    {
      event: { type: 'tool/result', seq: 5, time: 50, data: { callId: 'y', error: { message: 'no such file' } } },
    },
  ], 's1')
  assert.equal(messages[0].text, 'answer')
  assert.equal(messages[0].reasoning, 'why')
  assert.equal(messages[1].toolCard, 'terminal')
  assert.equal(messages[1].toolInput, '{"cmd":"ls","env":[]}')
  assert.equal(messages[1].toolOutput, 'a.txt')
  assert.equal(messages[1].toolState, 'completed')
  assert.equal(messages[2].toolState, 'failed')
  assert.equal(messages[2].toolError, 'no such file')
})

check('foldHistory marks failed tool results and keeps unknown calls', () => {
  const messages = foldHistory([
    { event: { type: 'tool/call', seq: 1, time: 10, data: { callId: 'a' } } },
    { event: { type: 'tool/result', seq: 2, time: 20, data: { callId: 'a', error: { message: 'boom' } } } },
    { event: { type: 'tool/result', seq: 3, time: 30, data: { callId: 'b' } }, view: { for: 'result', view: { title: 'Unknown tool' } } },
  ])
  assert.equal(messages.length, 2)
  assert.equal(messages[0].toolState, 'failed')
  assert.equal(messages[0].toolError, 'boom')
  assert.equal(messages[1].text, 'Unknown tool')
  assert.equal(messages[1].toolState, 'completed')
})

check('MuxFrameMapper streams deltas then reconciles the final message', () => {
  const mapper = new MuxFrameMapper()
  const events = []
  events.push(...mapper.map({ rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type: 'turn/start', seq: 1, time: 1, data: {} } } }))
  events.push(...mapper.map({ rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type: 'assistant/chunk', seq: 2, time: 2, data: { chunk: { type: 'text-delta', text: 'Hi' } } } } }))
  events.push(...mapper.map({ rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type: 'assistant/message', seq: 3, time: 3, data: { message: { content: [{ type: 'text', text: 'Hi' }] } } } } }))
  events.push(...mapper.map({ rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type: 'turn/end', seq: 4, time: 4, data: {} } } }))
  assert.deepEqual(events.map(e => e.type), ['session/updated', 'assistant/delta', 'assistant/done', 'session/updated', 'assistant/done'])
  assert.equal(events[3].historyRevision, '4')
  assert.equal(events[0].running, true)
  assert.equal(events[1].kind, 'text')
  assert.equal(events[3].running, false)
  assert.deepEqual(events[4], {type:'assistant/done', sessionId:'s1', turnStartedAt:1, turnCompletedAt:4})
})

check('Codex live completion and history keep answer phase, elapsed time and finish time', () => {
  const items = [
    { id:'a', type:'agentMessage', phase:'commentary', text:'progress' },
    { id:'b', type:'agentMessage', phase:'final_answer', text:'answer' },
  ]
  const turn = { id:'turn-1', status:'completed', startedAt:1780000000, completedAt:1780000287, durationMs:287015, items }
  const thread = { id:'t', turns:[turn] }
  const history = codexItemsToMessages(projectCodexHistory(thread), 'codex:t')
  let live = createCodexTimelineState({id:'t', turns:[]})
  live = reduceCodexTimelineFrame(live, { method:'turn/started', params:{turn:{id:turn.id, startedAt:turn.startedAt, items:[]}} })
  for (const item of items) live = reduceCodexTimelineFrame(live, { method:'item/completed', params:{turnId:turn.id, item} })
  assert.equal(live.items[0].turnStartedAt, 1780000000000)
  live = reduceCodexTimelineFrame(live, { method:'turn/completed', params:{turn:{...turn, startedAt:null, items:[]}} })
  for (const messages of [history, codexItemsToMessages(live.items, 'codex:t')]) {
    const answers = turnAnswers(messages)
    assert.deepEqual(answers.map(message => message.text), ['answer'])
    assert.deepEqual(turnTiming(messages, answers), {start:1780000000000, end:1780000287000, duration:287015})
  }
})

await checkAsync('Codex sent times use the opening turn clock only for the initial prompt, never for later steers', async () => {
  const sessionId = 'codex:t'
  const prompt = { id: 'p', type: 'userMessage', content: [{ type: 'text', text: 'Hi' }] }
  const steer = { id: 's', type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text: 'More' }] }
  const items = [prompt, steer, { ...prompt, id: 'later' }, { ...steer, id: 'timed', createdAt: 1780000007123 }]
  const turn = { id: 'turn', startedAt: 1780000005, items }
  const history = input => codexItemsToMessages(projectCodexHistory({ id: 't', createdAt: 1780000000, turns: [input] }), sessionId)
  const expected = [1780000005000, undefined, undefined, 1780000007123]
  assert.deepEqual(history(turn).map(row => row.createdAt), expected)
  assert.equal(history({ ...turn, items: [steer] })[0].createdAt, undefined)
  assert.equal(history({ ...turn, startedAt: null })[0].createdAt, undefined)
  assert.equal(history({ ...turn, items: [{ ...prompt, createdAt: 1780000006 }] })[0].createdAt, 1780000006000)
  let live = createCodexTimelineState({ id: 't', turns: [] })
  const emit = (method, params) => { live = reduceCodexTimelineFrame(live, { method, params }) }
  emit('turn/started', { turn: { ...turn, items: [] } })
  for (const [index, item] of items.entries()) {
    emit('item/started', { turnId: turn.id, item })
    emit('item/completed', { turnId: turn.id, item: { ...item, createdAt: undefined } })
    // Live rendering receives just the changed item, not the entire timeline.
    assert.equal(codexItemsToMessages([live.items.at(-1)], sessionId)[0].createdAt, expected[index])
  }
  emit('turn/completed', { turn: { ...turn, items: [items[2]], status: 'completed' } })
  assert.deepEqual(codexItemsToMessages(live.items, sessionId).map(row => row.createdAt), expected)
  const refreshed = await makeConnection().readCodexHistory({
    async history() {
      const untimed = items.map(item => ({ ...item, createdAt: undefined }))
      return { items: projectCodexHistory({ id: 't', turns: [{ id: turn.id, items: untimed }] }), running: false }
    },
  }, 't', sessionId, 200, live.items)
  assert.deepEqual(refreshed.messages.map(row => row.createdAt), expected)
  const virtual = sentAt => codexHistoryMessages({ records: [{ event: { type: 'user/message', time: 1780000099000,
    seq: 1, data: { sentAt, content: prompt.content } } }] }, sessionId)[0]
  assert.equal(virtual(1780000005000).createdAt, 1780000005000)
  assert.equal(virtual(0).createdAt, undefined)
  assert.equal(virtual(undefined).createdAt, undefined)
})

check('Codex reports real activity boundaries for statusless items and clears them on completion', () => {
  let state = createCodexTimelineState({ id: 'thread', turns: [] })
  const sessionId = 'codex:thread'
  const message = id => codexItemsToMessages(state.items.filter(row => row.nativeRef.itemId === id), sessionId)[0]
  const frame = (method, params) => { state = reduceCodexTimelineFrame(state, { method, params }) }
  const items = [
    { id: 'compact', type: 'contextCompaction' },
    { id: 'web', type: 'webSearch' },
    { id: 'thought', type: 'reasoning', summary: [] },
    { id: 'reply', type: 'agentMessage', text: '' },
  ]
  frame('turn/started', { turn: { id: 't', items: [] } })
  for (const item of items) frame('item/started', { turnId: 't', item })
  assert.deepEqual([message('compact').toolKind, message('compact').toolState], ['contextCompaction', 'running'])
  assert.equal(message('web').toolState, 'running')
  assert.deepEqual([message('thought').activityKind, message('thought').activityState], ['reasoning', 'running'])
  assert.equal(message('reply').activityState, 'running')
  frame('item/completed', { turnId: 't', item: items[0] })
  assert.equal(message('compact').toolState, 'completed')
  frame('item/reasoning/summaryTextDelta', { turnId: 't', itemId: 'thought', delta: 'step' })
  assert.equal(message('thought').reasoning, 'step')
  frame('item/completed', { turnId: 't', item: { ...items[1], status: 'failed' } })
  assert.equal(message('web').toolState, 'failed')
  frame('turn/completed', { turn: { id: 't', status: 'completed', items: [] } })
  assert.equal(message('thought').activityState, 'completed')
  assert.equal(message('reply').activityState, 'completed')
  const historic = status => codexItemsToMessages(projectCodexHistory({ id: 'thread', turns: [
    { id: 't', status, items: [items[0], { ...items[1], status: 'inProgress' }] },
  ] }), sessionId).map(row => row.toolState)
  assert.deepEqual(historic('inProgress'), ['completed', 'running'])
  assert.deepEqual(historic('completed'), ['completed', 'completed'])
})

check('Codex command previews preserve the exact UTF-16 prefix, separator and first line', () => {
  const limit = 256 * 1024
  for (const [command, aggregatedOutput] of [
    ['命令', undefined], ['命令', ''], [['git', 'status'], '文件\r\n第二行'],
    ['', '空命令'], ['\n第一行为空', '结果'], ['首行\r\n次行', '\n'.repeat(limit)],
    ['中'.repeat(limit + 1), '尾'], ['中'.repeat(limit), '尾'], ['中'.repeat(limit - 1), '尾'],
    ['中'.repeat(limit - 2), '尾'], ['中'.repeat(limit - 3), '尾'],
    ['读', '文'.repeat(limit - 4) + '📄尾'], ['读', '文'.repeat(limit - 5) + '📄'],
  ]) {
    const item = { id: 'cmd', type: 'commandExecution', command, aggregatedOutput }
    const items = projectCodexHistory({ id: 'thread', turns: [{ id: 'turn', items: [item] }] })
    const label = Array.isArray(command) ? command.join(' ') : command
    const original = aggregatedOutput ? label + '\n\n' + aggregatedOutput : label
    const expected = original.length > limit ? original.slice(0, limit) + '\n…' : original
    const [message] = codexItemsToMessages(items, 'codex:thread')
    assert.equal(items[0].text, expected)
    assert.equal(message.toolOutput, expected)
    assert.equal(message.text, expected.split('\n', 1)[0] || 'tool')
  }
})

check('clipped Codex tool and status deltas do not invalidate the timeline or swallow completion', () => {
  const cap = 256 * 1024
  for (const [type, method] of [
    ['commandExecution', 'item/commandExecution/outputDelta'], ['fileChange', 'item/fileChange/outputDelta'],
    ['reasoning', 'item/reasoning/textDelta'], ['plan', 'item/plan/delta'],
  ]) {
    let state = createCodexTimelineState({ id:'thread', turns:[] })
    const send = (method, params) => {
      state = reduceCodexTimelineFrame(state, { method, params:{ turnId:'t', itemId:'i', ...params } })
    }
    send('turn/started', {turn:{id:'t', items:[]}})
    send('item/started', {item:{id:'i', type, command:'run'}})
    const initial = state.items[0].text
    send(method, {delta:'x'.repeat(cap - initial.length)})
    assert.equal(state.items[0].text.length, cap)
    send(method, {delta:'中文'})
    assert.equal(state.items[0].text, initial + 'x'.repeat(cap - initial.length) + '\n…')
    const clipped = state
    for (let n = 0; n < 1000; n++) send(method, {delta:'another line'})
    assert.equal(state, clipped)
    send('item/completed', {item:{id:'i', type, command:'run', aggregatedOutput:'done', text:'done', status:'failed'}})
    assert.equal(state.items[0].status, 'failed')
    assert.ok(state.items[0].text.length < cap)
  }
})

check('Codex multipart display text counts separators and retains the original UTF-16 boundary', () => {
  const cap = 256 * 1024
  for (const parts of [['', '', 'a'], ['a'.repeat(cap)], ['a'.repeat(cap), ''], ['a'.repeat(cap - 2), '📝'], ['中'.repeat(cap + 1), 'b']]) {
    const original = parts.join('\n')
    const expected = original.length <= cap ? original : original.slice(0, cap) + '\n…'
    const [prompt, reasoning] = projectCodexHistory({id:'t', turns:[{id:'turn', items:[
      {type:'userMessage', content:parts.map((text, i) => i % 2 ? { text } : {content:text})},
      {type:'reasoning', summary:parts},
    ]}]})
    assert.equal(prompt.text, expected)
    assert.equal(reasoning.text, expected)
  }
})

check('turn progress follows live work, including parallel tools and legacy DSH streams', () => {
  const tool = (toolKind, toolState) => ({ id: toolKind, role: 'tool', toolKind, toolState, text: toolKind })
  const compact = tool('contextCompaction', 'running')
  const command = tool('commandExecution', 'running')
  assert.equal(currentTurnActivity([compact]).label, '正在压缩上下文')
  assert.equal(currentTurnActivity([command, tool('webSearch', 'running')]).kind, 'search')
  assert.equal(currentTurnActivity([command, tool('webSearch', 'completed')]).kind, 'command')
  assert.equal(currentTurnActivity([tool('contextCompaction', 'completed')]), undefined)
  assert.equal(currentTurnActivity([command, { id: 'next', role: 'user', text: 'next turn' }]), undefined)

  const think = { id: 'a', role: 'assistant', text: '', reasoning: 'working' }
  assert.equal(currentTurnActivity([think], 'a').kind, 'reasoning')
  assert.equal(currentTurnActivity([{ ...think, text: 'hello' }], 'a').kind, 'answering')
  assert.equal(currentTurnActivity([{ ...think, completedAt: 100 }], 'a'), undefined)
  assert.equal(currentTurnActivity([{ ...think, activityState: 'completed' }], 'a'), undefined)
  for (const activityKind of ['plan', 'reasoning']) {
    assert.equal(currentTurnActivity([{ ...think, reasoning: '', activityKind, activityState: 'running' }]).kind, activityKind)
  }
})

await checkAsync('Codex clipboard images use verified media types in live and stored messages', async () => {
  const connection = makeConnection()
  const sessionId = 'codex:images'
  const stem = 'codex-clipboard-aabbccdd-1234-5678-abcd-123456789012.'
  const name = stem + 'JpEg'
  const item = { id:'prompt', type:'userMessage', content:[
    { type:'localImage', path:'C:\\Temp\\' + name },
    { type:'localImage', path:'/tmp/' + stem + 'jpg' },
    { type:'localImage', path:'/tmp/' + stem + 'svg' },
    { type:'localImage', path:'/tmp/' + stem.replace('abcd-', 'a-bcd') + 'jpg' },
    { type:'text', path:'/tmp/' + stem + 'gif', text:'Inspect these files' },
  ] }
  const history = projectCodexHistory({ id:'images', turns:[{ id:'turn', items:[item] }] })
  const live = reduceCodexTimelineFrame(createCodexTimelineState({ id:'images', turns:[] }),
    { method:'item/completed', params:{ turnId:'turn', item } })
  for (const items of [history, live.items]) {
    const [message] = codexItemsToMessages(items, sessionId)
    assert.deepEqual(message.attachments, [{name}, {name:stem + 'jpg'}])
  }
  let response = {mediaType:'image/jpeg', data:'/9j/4A=='}
  const calls = []
  connection.core = {async rpc(method, params) {
    if (method === 'codex.app.transfer.chunk') calls.push(JSON.parse(Buffer.from(params.data, 'base64').toString()))
    if (method === 'codex.app.transfer.commit') return {kind:'inline', response}
  }}
  const read = file => connection.clipboardImage(sessionId, file)
  assert.equal(await read(name), 'data:image/jpeg;base64,/9j/4A==')
  await assert.rejects(read('../' + name), /图片不可用/)
  assert.deepEqual(calls, [{method:'dsh/sessionAttachment', params:{threadId:'images', attachmentId:'clipboard:' + name}}])
  await assert.rejects(read(stem + 'png'), /图片不可用/)
  response = {mediaType:'image/jpeg', data:'iVBORw0KGgo='}
  await assert.rejects(read(name), /图片不可用/)
  response = {mediaType:'image/svg+xml', data:'/9j/4A=='}
  await assert.rejects(read(name), /图片不可用/)
  response = {data:'iVBORw0KGgo='}
  assert.equal(await read(stem + 'PNG'), 'data:image/png;base64,iVBORw0KGgo=')
})

check('Codex question replies render from native history, live data and old plain-text previews', () => {
  const sessionId = 'codex:q'
  const replies = [{ question: '采用哪一种？', answer: '选项 B' }, { question: '还有补充吗？', answer: '第一行\n第二行 <原文>' }]
  const items = replies.map((entry, i) => ({ ...entry, questionItemId: JSON.stringify(['request_user_input_async', 'call_test', i]) }))
  const wrap = rows => '<send_user_message_question_reply>\n' + JSON.stringify(rows) + '\n</send_user_message_question_reply>'
  const text = wrap(items)
  const item = { id: 'reply', type: 'userMessage', content: [{ type: 'text', text }] }
  const thread = { id: 'q', turns: [{ id: 't', status: 'completed', items: [item] }] }
  const live = reduceCodexTimelineFrame(createCodexTimelineState({ id: 'q', turns: [] }),
    { method: 'item/completed', params: { turnId: 't', item } })
  for (const message of [codexItemsToMessages(projectCodexHistory(thread), sessionId)[0],
    codexItemsToMessages(live.items, sessionId)[0], { role: 'user', text }]) {
    assert.equal(message.role, 'user')
    assert.deepEqual(codexQuestionReplies(sessionId, message.text), replies)
  }
  for (const ordinary of ['显示示例：' + text, '\`\`\`\n' + text + '\n\`\`\`', text + ' extra', wrap([]),
    wrap([items[0], { ...items[1], answer: null }]), wrap([{ ...items[0], questionItemId: ' ' }]),
    text.replace('</send_user_message_question_reply>', '')]) {
    assert.equal(codexQuestionReplies(sessionId, ordinary), undefined)
  }
  assert.equal(codexQuestionReplies('dsh-session', text), undefined)
  assert.deepEqual(codexQuestionReplies(sessionId, wrap({ ...replies[0], questionItemId: 'legacy-question' })), [replies[0]])
  const encoded = encodeCodexQuestionReplies(items.map(({ questionItemId: id, question: title, answer }) => ({ id, title, answer })))
  assert.deepEqual(codexQuestionReplies(sessionId, encoded), replies)
  const ideReply = '# Context from my IDE setup:\nactive file: a.txt\n## My request for Codex:\n' + wrap(items[1])
  const single = wrap(items[0])
  const steer = {id:'steer', type:'steeringUserMessage', input:[{type:'text', text:single}]}
  const project = item => codexItemsToMessages(projectCodexHistory({
    id:'q', turns:[{id:'t', items:[item]}],
  }), sessionId)
  for (const item of [{...steer, status:'accepted'}, {...steer, steerAcknowledged:true}]) {
    assert.deepEqual([...codexQuestionHistory(project(item)).answered], [items[0].questionItemId])
  }
  assert.equal(codexQuestionHistory(project({...steer, status:'pending'})).answered.size, 0)
  assert.deepEqual([...codexQuestionHistory([
    { role: 'user', text: single }, { role: 'user', text: ideReply }, { role: 'user', text: single },
    { role: 'assistant', text: wrap({ ...items[0], questionItemId: 'assistant-quote' }) },
    { id:'local-user-42-1', role:'user', text:wrap({ ...items[0], questionItemId:'optimistic' }) },
    { role: 'user', text: 'Quoted:\n' + wrap({ ...items[0], questionItemId: 'user-quote' }) },
  ]).answered], items.map(item => item.questionItemId))
})

check('structured questions appear with their options in native history and live items', () => {
  const questions = [{ title: '选哪一个？', options: ['方案甲', '方案乙'] }, { title: '还有补充吗？', options: null }]
  const input = { type: 'agentMessage', id: 'ask', phase: 'final_answer', text: '选哪一个？\n- 方案甲', questions }
  const thread = { id: 'q', turns: [{ id: 'turn', status: 'completed', items: [input] }] }
  const live = reduceCodexTimelineFrame(createCodexTimelineState({ id: 'q', turns: [] }),
    { method: 'item/completed', params: { turnId: 'turn', item: input } })
  for (const items of [projectCodexHistory(thread), live.items]) {
    const [message] = codexItemsToMessages(items, 'codex:q')
    assert.equal(message.text, '选哪一个？\n- 方案甲\n\n- 方案乙\n\n还有补充吗？')
    assert.equal(message.codexQuestionIntro, undefined)
    assert.deepEqual(message.codexAsyncQuestions, questions.map(({ title, options }, index) =>
      ({ id: JSON.stringify(['request_user_input_async', 'ask', index]), title, options: options ?? [] })))
  }
  const ordinary = { ...input, text: '1. 普通列表', questions: null }
  const plain = reduceCodexTimelineFrame(live, { method: 'item/completed', params: { turnId: 'turn', item: ordinary } })
  assert.equal(codexItemsToMessages(plain.items, 'codex:q')[0].text, ordinary.text)
  assert.equal(codexItemsToMessages(plain.items, 'codex:q')[0].codexAsyncQuestions, undefined)
})

check('native and virtual question ids match on replay, and old plain-text items stay readable', () => {
  const sessionId = 'codex:q'
  const questions = [null, { title: 'Choice?', options: ['A', 'B'] }, { title: 'Other?', options: null, questionItemId: 'explicit' }]
  const nativeItem = { type: 'agentMessage', id: 'call_1', text: '', delivery: 'async', questions }
  const native = item => codexItemsToMessages(projectCodexHistory({ id: 'q', turns: [{ id: 't', items: [item] }] }), sessionId)[0]
  const page = { questionItems: { call_1: questions }, records: [{ event: { type: 'assistant/message', seq: 0,
    data: { message: { id: 'call_1', role: 'assistant', content: [{ type: 'text', text: '' }] } } } }] }
  const message = native(nativeItem)
  assert.deepEqual(message.codexAsyncQuestions, [
    { id: '["request_user_input_async","call_1",1]', title: 'Choice?', options: ['A', 'B'] },
    { id: '["request_user_input_async","call_1",2]', legacyId: 'explicit', title: 'Other?', options: [] },
  ])
  const [virtual] = codexHistoryMessages(page, sessionId)
  assert.deepEqual(virtual.codexAsyncQuestions, message.codexAsyncQuestions)
  const canonicalId = message.codexAsyncQuestions[1].id
  const answer = (id, title, text) => ({ role: 'user', text: encodeCodexQuestionReplies([{ id, title, answer: text }]) })
  const legacyReply = answer('explicit', 'Other?', 'keep this old reply')
  const other = native({ ...nativeItem, id: 'call_2', questions: [{ title: 'Other?', id: 'explicit' }] })
  const different = native({ ...nativeItem, id: 'call_3', questions: [{ title: 'Different?', id: 'explicit' }] })
  for (const question of [message, virtual]) {
    const history = codexQuestionHistory([legacyReply, question, { ...legacyReply, id: 'local-user-1' }])
    assert.equal(history.legacyAnswers.size, 0)
    const recovered = codexQuestionHistory([question, legacyReply, other, answer('explicit', 'Other?', 'ambiguous'),
      different, answer('explicit', 'Different?', 'unambiguous')])
    assert.equal(recovered.answered.size, 0)
    assert.deepEqual([...recovered.legacyAnswers], [[canonicalId, 'keep this old reply'],
      [different.codexAsyncQuestions[0].id, 'unambiguous']])
    const sent = answer(canonicalId, 'Other?', recovered.legacyAnswers.get(canonicalId))
    assert.deepEqual([...codexQuestionHistory([question, legacyReply, sent]).answered], [canonicalId])
  }
  assert.equal(virtual.text, message.text)
  assert.match(virtual.text, /- A\n- B/)
  const oldPage = { records: [{ event: { type: 'assistant/message', seq: 0, data: { message: { id: 'call_1', content: message.text } } } }] }
  assert.equal(codexHistoryMessages(oldPage, sessionId)[0].text, message.text)
  assert.equal(codexHistoryMessages(oldPage, sessionId)[0].codexAsyncQuestions, undefined)
  assert.deepEqual(native({ ...nativeItem, delivery: 'other' }).text, message.text)
  assert.equal(native({ ...nativeItem, delivery: 'other' }).codexAsyncQuestions, undefined)
  assert.equal(native({ ...nativeItem, id: undefined }).codexAsyncQuestions, undefined)
  const intro = '部署前请确认，Choice? 需要你决定。\r\n\r\n    A\r\n\r\n~~~text\r\n- B\r\nChoice?\r\n~~~\r\n\r\n请看上面的代码。'
  const body = intro + '\r\n1. Choice?\r\n- A\r\n• B\r\nOther?'
  const withIntro = native({ ...nativeItem, text: body })
  assert.equal(withIntro.codexQuestionIntro, intro)
  assert.ok(withIntro.text.includes(body))
  page.records[0].event.data.message.content[0].text = body
  assert.equal(codexHistoryMessages(page, sessionId)[0].codexQuestionIntro, intro)
  // A Markdown code span can contain whole lines of text identical to option labels.
  const code = '请看 `\nA\n` 的写法。'
  assert.equal(native({ ...nativeItem, text: code + '\nA' }).codexQuestionIntro, code)
  assert.equal(native({ ...nativeItem, text: 'Choice?\n1) A\n* B\nOther?' }).codexQuestionIntro, undefined)
  const earlierQuestion = { ...withIntro, assistantPhase: 'commentary' }
  const finalAnswer = { id:'final', role:'assistant', text:'Finished', assistantPhase:'final_answer' }
  assert.deepEqual(turnAnswers([earlierQuestion, finalAnswer]), [earlierQuestion, finalAnswer])
})

check('DSH keeps legacy multipart answers and omits unknown completion timing', () => {
  const streamed = foldHistory([
    {event:{type:'assistant/chunk',seq:1,time:100,data:{chunk:{type:'reasoning-delta',text:'working'}}}},
    {event:{type:'assistant/chunk',seq:2,time:110,data:{chunk:{type:'text-delta',text:'answer'}}}},
    {event:{type:'assistant/message',seq:3,time:120,data:{message:{content:'answer'}}}},
  ])
  assert.equal(streamed.length, 1)
  assert.equal(streamed[0].reasoning, 'working')
  const messages = foldHistory(history, 's')
  messages.push({...messages.at(-1), id:'more', text:'second paragraph'})
  assert.deepEqual(turnAnswers(messages).map(message => message.text), ['Hello done','second paragraph'])
  const unknown = [{id:'msg',role:'assistant',text:'answer',createdAt:1760000000000}]
  assert.deepEqual(turnTiming(unknown, turnAnswers(unknown)), {start:undefined, end:undefined, duration:undefined})
  const ended = foldHistory([{event:{type:'turn/start',seq:0,time:900,data:{}}}, ...history,
    {event:{type:'turn/end',seq:8,time:1900,data:{}}}], 's')
  assert.deepEqual(turnTiming(ended,turnAnswers(ended)), {start:900,end:1900,duration:1000})
})

await checkAsync('DSH terminal failures survive history and replay without publishing provider diagnostics', async () => {
  const sessionId = 's-1'
  const error = { code: 'NO_ADAPTER', message: 'no adapter registered for provider "deepseek" https://private.example/sk-key', requestId: 'secret' }
  const event = { type: 'turn/end', seq: 5, time: 1800, data: { turn: 1, reason: { kind: 'error', error } } }
  const mapper = new MuxFrameMapper()
  const live = () => mapper.map({ rpcId: '', payload: { type: 'session/event', sessionId, event } })
  const mapped = live()
  assert.equal(mapped.at(-1).failed, true)
  assert.equal(mapped.at(-1).turnCompletedAt, 1800)
  assert.equal(mapped.find(item => item.type === 'session/updated').running, false)
  const notice = mapped.find(item => item.type === 'message/updated').message
  assert.equal(notice.noticeKind, 'dsh-error')
  assert.match(notice.text, /本轮运行失败.*deepseek.*NO_ADAPTER.*切换/)
  assert.doesNotMatch(JSON.stringify(mapped), /private|sk-key|secret/)
  assert.deepEqual(live()[0].message, notice)
  assert.deepEqual(foldHistory([{ event }, { event }], sessionId), [notice])
  const history = (reason, id = sessionId) => foldHistory([{ event: { ...event, data: { reason } } }], id)
  assert.deepEqual(history({kind: 'error', error: { code: 'UNKNOWN', message: error.message }}), [notice])
  assert.doesNotMatch(history({ kind: 'error', error: { code: 'secret', message: 'sk-key' } })[0].text, /sk-key|secret/)
  assert.match(history({ kind: 'interrupted' })[0].text, /退出/)
  assert.match(history({ kind: 'aborted', reason: { kind: 'hook', reason: 'deepseek-account\/signed-out' } })[0].text, /登录/)
  for (const kind of ['completed', 'aborted', 'forked', 'max-tokens']) assert.deepEqual(history({ kind }), [])
  for (const id of ['codex:thread', 'claude:session']) assert.deepEqual(history(event.data.reason, id), [])
  const client = makeConnection()
  client.alpha = { async sessionPrompt() { throw new RemoteGatewayError(error.code, error.message) } }
  await assert.rejects(client.prompt(sessionId, 'test'), failure => /NO_ADAPTER/.test(failure.message) && !/private/.test(failure.message))
})

check('Codex quota produces one safe, durable notice across native and virtual history', () => {
  const sessionId = 'codex:thread'
  const error = { codexErrorInfo: 'usageLimitExceeded', message: 'You’ve hit your usage limit. Visit https://private.example/token or try again at Nov 26th, 2026 4:35 PM.' }
  const turn = { id: 'turn', status: 'failed', error, items: [{ type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'hello' }] }] }
  const expected = 'Codex 订阅额度已用完。Codex 提示可在 Nov 26th, 2026 4:35 PM 重试。'
  const history = codexItemsToMessages(projectCodexHistory({ id: 'thread', turns: [turn] }), sessionId)
  const reason = { kind: 'error', turnId: turn.id, error: { code: 'usageLimitExceeded', message: 'Try again at Nov 26th, 2026 4:35 PM.' } }
  const event = { type: 'turn/end', seq: 2, time: 42, data: { reason } }
  const paged = foldHistory([{ event }], sessionId)
  const mapped = new MuxFrameMapper().map({ rpcId: '', payload: { type: 'session/event', sessionId, event } })
  for (const notice of [history.at(-1), paged[0], mapped[0].message]) {
    assert.equal(notice.id, 'codex:thread:turn:usage-limit')
    assert.equal(notice.role, 'notice')
    assert.equal(notice.noticeKind, 'codex-usage-limit')
    assert.equal(notice.text, expected)
  }
  assert.equal(mapped.at(-1).failed, true)
  assert.equal(codexUsageLimit({ codexErrorInfo: 'rateLimitExceeded', message: error.message }), undefined)
  assert.equal(codexUsageLimit({ message: 'HTTP 429 Too many requests' }), undefined)
  assert.deepEqual(codexUsageLimit({ message: error.message }), { retryAtText: 'Nov 26th, 2026 4:35 PM' })
  assert.deepEqual(codexUsageLimit({ ...error, resetsAt: 1780001234 }), { resetsAt: 1780001234000 })
  assert.deepEqual(codexUsageLimit({ code: -32000, data: { error: { type: 'usage_limit_reached', resets_at: 1780001234 } } }),
    { resetsAt: 1780001234000 })
  assert.deepEqual(codexUsageLimit({ codex_error_info: 'usage_limit_exceeded' }), {})
  assert.deepEqual(codexUsageLimit({ ...error, message: 'arbitrary diagnostics' }), {})
  assert.match(toReadableError(Object.assign(new Error('private details'), { code: 'CODEX_USAGE_LIMIT_EXCEEDED' })).message,
    /^Codex 订阅额度已用完。请在额度重置后重试。$/)
})

await checkAsync('permission changes display the mode confirmed by the Host', async () => {
  const connection = makeConnection()
  const events = []
  connection.options.onEvent = event => events.push(event)
  connection.currentSessionId = 'codex:session'
  let response = { threadSettings: { sandbox: 'workspace-write', approvalPolicy: 'on-request' } }
  connection.core = { rpc: async method => method === 'codex.app.transfer.commit' ? { kind: 'inline', response } : {} }
  await connection.selectPermission('codex:session', 'danger-full-access')
  response = { threadSettings: {sandboxPolicy:{type:'workspaceWrite'}, approvalPolicy:'on-request', approvalsReviewer:'guardian_subagent'} }
  await connection.selectPermission('codex:session', 'auto-review')
  response = {}
  await connection.selectPermission('codex:session', 'danger-full-access')
  assert.deepEqual(events.map(event => event.preset), ['workspace-write', 'auto-review', undefined])
})

await checkAsync('Codex goal commands read and update the native goal without sending a second prompt', async () => {
  const connection = makeConnection()
  const calls = []
  let goal = null
  connection.newCodexThreads.add('session')
  connection.historyCache.set('codex:session', {messages: [], limit: 200})
  connection.codexModels.set('session', {provider:'codex', model:'fixture', reasoningEffort:'high', serviceTier:'fast'})
  connection.hostRuntimeCapabilities = () => ({codexServiceTier:'supported'})
  connection.core = {rpc: async (method, request) => {
    assert.equal(method, 'codex.app.call')
    calls.push(request.method)
    assert.equal(request.params.threadId, 'session')
    if (request.method === 'thread/goal/set') {
      assert.deepEqual(request.params,{threadId:'session', objective:'检查构建', model:'fixture', effort:'high', serviceTier:'fast'})
      goal = {threadId:'session', objective:request.params.objective, status:'active'}
    } else assert.deepEqual(request.params,{threadId:'session'})
    return {goal}
  }}
  assert.match((await connection.executeCommand('codex:session', '/goal')).text, /尚未设置目标/)
  assert.equal(connection.newCodexThreads.has('session'), true)
  assert.match((await connection.executeCommand('codex:session', '/goal  检查构建')).text, /进行中.*检查构建/)
  assert.equal(connection.newCodexThreads.has('session'), false)
  assert.equal(connection.historyCache.has('codex:session'), false)
  assert.match((await connection.executeCommand('codex:session', '/goal')).text, /检查构建/)
  assert.deepEqual(calls, ['thread/goal/get', 'thread/goal/set', 'thread/goal/get'])
  goal.threadId = 'other'
  await assert.rejects(connection.executeCommand('codex:session', '/goal'), /当前会话目标/)
})

await checkAsync('Codex fallback pins the first cursor and folds tool calls split across pages only once', async () => {
  const connection = makeConnection()
  const requests = []
  const record = (seq, type, data) => ({ event: { seq, type, data } })
  const message = text => ({content:[{type:'text', text}]})
  const codex = {
    async history() { throw new Error('legacy host') },
    async request(method, params) {
      assert.equal(method, 'dsh/sessionHistory')
      requests.push(params)
      if (params.beforeSeq === undefined) return {cursor:4, records:[
        record(3, 'tool/result', {callId:'c1', message:message('ok')}),
        record(4, 'assistant/message', {message:message('done')}),
      ], hasMore:true, observedState:'idle'}
      if (params.beforeSeq === 3) return {cursor:5, records:[record(2, 'tool/call', {callId:'c1', name:'shell', arguments:{cmd:'ls'}})], hasMore:true}
      return {cursor:5, records:[record(1, 'user/message', {message:message('begin')})], hasMore:false}
    },
  }
  const snapshot = await connection.readCodexHistory(codex, 't', 'codex:t', 500)
  assert.deepEqual(requests, [{threadId:'t', maxMessages:200}, ...[3, 2].map(beforeSeq => ({threadId:'t', maxMessages:200, beforeSeq, throughSeq:4}))])
  assert.deepEqual(snapshot.messages.map(row => row.role), ['user', 'tool', 'assistant'])
  assert.equal(snapshot.messages[1].toolOutput, 'ok')
  assert.equal(snapshot.observedState, 'idle')
})
await checkAsync('Codex fallback refuses stalled or cancelled pagination without caching a partial transcript', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController()
    let reads = 0
    const codex = {
      async history() { throw new Error('legacy host') },
      async request() {
        if (++reads > 2) throw new Error('pagination loop')
        if (cancel) controller.abort()
        return {cursor:1, records:[{event:{seq:1, type:'user/message', data:{}}}], hasMore:true}
      },
    }
    await assert.rejects(makeConnection().readCodexHistory(codex, 't', 'codex:t', 200, [], controller.signal),
      cancel ? {name:'AbortError'} : /分页/)
    assert.equal(reads, cancel ? 1 : 2)
  }
})
await checkAsync('ACP transfer errors do not replace history with an empty success and retry reads the Host', async () => {
  const connection = makeConnection()
  let calls = 0
  connection.acpClient = () => ({ async transferCall() {
    if (++calls === 1) throw new Error('timeout')
    if (calls === 2) return {}
    return {events:[{ type:'user/message', seq:1, data:{message:{content:[{type:'text', text:'kept'}]}} }]}
  } })
  const id = 'cursor:thread'
  await assert.rejects(connection.openSession(id), /timeout/)
  assert.equal(connection.historyCache.has(id), false)
  await assert.rejects(connection.history(id), /格式/)
  assert.equal((await connection.history(id))[0].text, 'kept')
  assert.equal(calls, 3)
})

await checkAsync('Codex paged-history fallback retains a live quota notice', async () => {
  const connection = makeConnection()
  const item = { id: 'codex:thread:turn:usage-limit', sessionId: 'codex:thread', backend: 'codex', kind: 'error',
    status: 'failed', nativeRef: { threadId: 'thread', turnId: 'turn' }, usageLimit: {} }
  const snapshot = await connection.readCodexHistory({
    async history() { throw new Error('legacy read failed') },
    async request() { return { records: [], nextCursor: null } },
  }, 'thread', 'codex:thread', 200, [item])
  assert.equal(snapshot.messages.length, 1)
  assert.equal(snapshot.messages[0].id, item.id)
  assert.equal(snapshot.messages[0].noticeKind, 'codex-usage-limit')
  const native = await connection.readCodexHistory({
    async history() { return { items: [], running: false } },
  }, 'thread', 'codex:thread', 200, [item])
  assert.deepEqual(native.messages.map(row => row.id), [item.id])
  const quota = Object.assign(new Error('quota'), { code: 'CODEX_USAGE_LIMIT_EXCEEDED' })
  const recovered = await connection.readCodexHistory({
    async history() { throw quota },
    async request() { return { records: [] } },
  }, 'thread', 'codex:thread', 200)
  assert.deepEqual(recovered.messages.map(message => message.noticeKind), ['codex-usage-limit'])
  await assert.rejects(connection.readCodexHistory({
    async history() { throw quota },
    async request() { throw Object.assign(new Error('legacy read failed'), { code: 'CODEX_UPSTREAM_ERROR' }) },
  }, 'thread', 'codex:thread', 200), error => error === quota)
})

function codexTailPage(id, text) {
  const turns = text ? [{ id: 'turn', status: 'completed', items: [{ type: 'agentMessage', id: 'answer', text }] }] : []
  return { session: { id: 'codex:' + id }, items: projectCodexHistory({ id, turns }), hasMoreTurns: false }
}

await checkAsync('Codex prefetch uses only the index and keeps local history on a miss or an empty tail', async () => {
  const { createRemoteClient } = await import(new URL('index.ts', lib))
  const client = createRemoteClient()
  const connection = makeConnection()
  client.connection = connection
  const cache = new SessionHistoryCache({ serverUrl: 'https://test.invalid', account: 'reader' }, true)
  const prior = [{ id: 'old', role: 'assistant', text: 'cached' }]
  const signal = new AbortController().signal
  const calls = []
  connection.core = { async rpc(method, payload, receivedSignal) {
    const { threadId } = payload.params
    calls.push(threadId)
    assert.equal(method, 'codex.app.call')
    assert.deepEqual(payload, { method: 'dsh/threadHistoryTail', params: { threadId, maxTurns: 2, indexedOnly: true } })
    assert.equal(receivedSignal, signal)
    if (threadId === 'miss') throw new RemoteGatewayError('CODEX_TAIL_UNAVAILABLE', 'Thread not found in index')
    if (threadId === 'denied') throw new RemoteGatewayError('CODEX_THREAD_NOT_ALLOWED', 'Access revoked')
    return codexTailPage(threadId, threadId === 'empty' ? undefined : 'new')
  } }
  for (const id of ['codex:miss', 'codex:empty']) {
    cache.write('host', id, prior, Date.now() - 1)
    const rows = await client.previewHistory(id, signal, { indexedOnly: true })
    assert.deepEqual(rows, [])
    cache.writePreview('host', id, rows, Date.now())
    assert.deepEqual(cache.readFull('host', id), prior)
  }
  const rows = await client.previewHistory('codex:available', signal, { indexedOnly: true })
  assert.equal(rows[0].text, 'new')
  await assert.rejects(client.previewHistory('codex:denied', signal, { indexedOnly: true }),
    error => error.code === 'CODEX_THREAD_NOT_ALLOWED')
  assert.deepEqual(calls, ['miss', 'empty', 'available', 'denied'])
})

await checkAsync('rejecting indexed Codex prefetch never disables a clicked preview or retries it automatically', async () => {
  for (const code of ['INVALID_MESSAGE', 'METHOD_NOT_FOUND', 'METHOD_NOT_ALLOWED', 'FEATURE_NOT_SUPPORTED', 'UNSUPPORTED']) {
    const connection = makeConnection()
    const signal = new AbortController().signal
    const calls = []
    connection.core = { async rpc(method, payload) {
      calls.push(payload.params)
      assert.equal(method, 'codex.app.call')
      assert.equal(payload.method, 'dsh/threadHistoryTail')
      if (payload.params.indexedOnly) throw new RemoteGatewayError(code, 'Unsupported option')
      return codexTailPage(payload.params.threadId, 'clicked')
    } }
    assert.deepEqual(await connection.previewHistory('codex:first', signal, { indexedOnly: true }), [])
    assert.deepEqual(await connection.previewHistory('codex:second', signal, { indexedOnly: true }), [])
    assert.equal((await connection.previewHistory('codex:first', signal))[0].text, 'clicked')
    assert.deepEqual(calls, [{ threadId: 'first', maxTurns: 2, indexedOnly: true }, { threadId: 'first', maxTurns: 2 }])
  }
})

await checkAsync('a cancelled index probe cannot disable the next probe or select a Codex session', async () => {
  const connection = makeConnection()
  const cancelled = new AbortController()
  const calls = []
  connection.core = { async rpc(method, { params }, signal) {
    calls.push(params.threadId)
    assert.equal(method, 'codex.app.call')
    if (signal === cancelled.signal) {
      cancelled.abort()
      throw new RemoteGatewayError('INVALID_MESSAGE', 'late reply')
    }
    return codexTailPage(params.threadId, 'warm')
  } }
  await connection.previewHistory('codex:old', cancelled.signal, { indexedOnly: true })
  const rows = await connection.previewHistory('codex:new', new AbortController().signal, { indexedOnly: true })
  assert.equal(rows[0].text, 'warm')
  assert.deepEqual(calls, ['old', 'new'])
  assert.equal(connection.currentSessionId, undefined)
})

await checkAsync('Harness previews stay off the Codex transport', async () => {
  const connection = makeConnection()
  const signal = new AbortController().signal
  connection.core = { rpc: assert.fail }
  connection.alpha = { async sessionPreview(...args) {
    assert.deepEqual(args, ['harness-session', 16, signal])
    return []
  } }
  await connection.previewHistory('harness-session', signal)
})

await checkAsync('revoked access invalidates a Codex preview even when the gateway uses a generic message', async () => {
  const denied = Object.assign(new Error('Request rejected'), { code: 'CODEX_THREAD_NOT_ALLOWED' })
  let fallback = false
  const connection = makeConnection()
  await assert.rejects(connection.readCodexHistory({
    async history() { throw denied },
    async request() { fallback = true; return { records: [] } },
  }, 'thread', 'codex:thread', 200), error => toReadableError(error).code === denied.code)
  assert.equal(fallback, false)
})

await checkAsync('a quota error while subscribing keeps readable history and retries the selected Codex stream', async () => {
  const connection = makeConnection()
  const events = []
  const calls = []
  const sessionId = 'codex:thread'
  const thread = { id: 'thread', status: { type: 'idle' }, turns: [{
    id: 'old', status: 'completed', items: [{ type: 'agentMessage', id: 'answer', text: 'previous answer' }],
  }] }
  let quota = true
  connection.options.onEvent = event => events.push(event)
  connection.core = {
    onEvent() { return () => {} },
    async rpc(method, payload) {
      calls.push(payload.method ?? method)
      if (method === 'codex.app.stream.open' && quota) throw Object.assign(new Error('limit'), { code: 'CODEX_USAGE_LIMIT_EXCEEDED' })
      if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: { thread } }
      if (payload.method === 'thread/read') return { thread }
      if (payload.method === 'turn/start') return { turn: { id: 'next' } }
      return {}
    },
  }
  const originalNow = Date.now
  const originalTimeout = globalThis.setTimeout
  const previousDocument = globalThis.document
  globalThis.document = { hidden: false }
  let clock = originalNow()
  let refresh
  Date.now = () => clock
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay !== 2500) return originalTimeout(callback, delay, ...args)
    refresh = callback
  }
  try {
    await connection.openSession(sessionId)
    const history = await connection.history(sessionId)
    assert.deepEqual(history.map(row => row.role), ['assistant', 'notice'])
    assert.equal(history[0].text, 'previous answer')
    await assert.rejects(connection.prompt(sessionId, 'draft'), /订阅额度已用完/)
    assert.equal(calls.includes('turn/start'), false)
    assert.equal(connection.currentSessionId, sessionId)
    assert.equal(events.filter(event => event.type === 'message/updated' && event.message.noticeKind === 'codex-usage-limit').length, 1)
    assert.equal(events.some(event => event.type === 'session/inputSubscription' && event.connected), false)
    quota = false
    clock += 11000
    refresh()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual((await connection.history(sessionId)).map(row => row.role), ['assistant'])
    assert.deepEqual(events.filter(event => event.type === 'session/inputSubscription'), [
      { type: 'session/inputSubscription', sessionId, connected: true },
    ])
    await connection.prompt(sessionId, 'draft')
    assert.equal(calls.filter(call => call === 'turn/start').length, 1)
  } finally {
    Date.now = originalNow
    globalThis.setTimeout = originalTimeout
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
    await connection.closeSession()
  }
})

for (const modern of [false, true]) await checkAsync(
  `Codex rechecks unchanged unloaded threads after 10s with ${modern ? 'explicit unknown' : 'legacy'} metadata`, async () => {
    const connection = makeConnection()
    const sessionId = 'codex:unloaded'
    const answer = { type: 'agentMessage', id: 'answer', text: 'first' }
    const turn = { id: 'turn', status: 'completed', items: [answer] }
    const thread = { id: 'unloaded', updatedAt: 1, status: { type: 'notLoaded' }, turns: [turn] }
    const metadata = modern ? { observedState: 'unknown', historyRevision: 'v1' } : {}
    let metadataReads = 0, fullReads = 0, limited = false
    const observed = [], activity = []
    connection.options.onEvent = event => {
      if (event.type === 'session/observed') observed.push(event.state)
      if (event.type === 'session/updated') activity.push(event.observedState)
    }
    connection.core = {
      onEvent() { return () => {} },
      async rpc(method, payload) {
        if (method === 'codex.app.transfer.commit') {
          fullReads++
          if (limited) throw Object.assign(new Error('Rate limited'), { code: 'RATE_LIMITED' })
          const state = turn.status === 'completed' ? 'idle' : 'unknown'
          return { kind: 'inline', response: { thread, ...(modern && { observedState: state }) } }
        }
        if (payload.method === 'thread/read') {
          metadataReads++
          assert.equal(payload.params.includeTurns, false)
          return { thread: { ...thread, turns: [] }, ...metadata }
        }
        if (payload.method === 'dsh/submitInput') {
          return { status: 'started', turnId: 'new-turn', clientUserMessageId: payload.params.clientUserMessageId }
        }
        return {}
      },
    }
    const now = Date.now, timeout = globalThis.setTimeout, previousDocument = globalThis.document
    let clock = now(), scheduled
    globalThis.document = { hidden: false }
    Date.now = () => clock
    globalThis.setTimeout = (callback, delay) => { scheduled = { callback, delay } }
    const poll = async (delay = 2500) => {
      assert.equal(scheduled.delay, delay)
      clock += delay
      const task = scheduled
      scheduled = undefined
      task.callback()
      await new Promise(resolve => setImmediate(resolve))
    }
    try {
      await connection.openSession(sessionId)
      for (let i = 0; i < 3; i++) await poll()
      assert.deepEqual([metadataReads, fullReads], [4, 1])
      answer.text = 'silent write'
      await poll()
      assert.equal(fullReads, 2)
      assert.equal((await connection.history(sessionId))[0].text, 'silent write')
      assert.deepEqual(observed, ['unknown', 'idle'])
      assert.deepEqual(activity, ['idle'])

      if (modern) metadata.historyRevision = 'v2'
      else thread.updatedAt++
      await poll()
      assert.equal(fullReads, 3)
      connection.refreshCodexSelection()
      await poll(0)
      assert.equal(fullReads, 4)

      limited = true
      for (let i = 0; i < 4; i++) await poll()
      assert.equal(fullReads, 5)
      assert.equal(observed.at(-1), 'unknown')
      assert.equal(activity.at(-1), 'unknown')
      limited = false
      turn.status = 'interrupted'
      await poll(5000)
      assert.equal(fullReads, 6)
      assert.equal(observed.at(-1), 'unknown')
      assert.equal(activity.at(-1), 'unknown')

      if (modern) {
        turn.status = 'completed'
        metadata.historyRevision = 'v3'
        await poll()
        assert.equal(observed.at(-1), 'idle')
        // A send receipt can precede the first live turn/started notification.
        const receipts = []
        assert.equal(await connection.submitCodexInput(sessionId, 'next', [], undefined, undefined, id => receipts.push(id)), 'started')
        assert.deepEqual(receipts, ['new-turn'])
        await poll()
        assert.equal(fullReads, 8)
      }
    } finally {
      Date.now = now
      globalThis.setTimeout = timeout
      if (previousDocument === undefined) delete globalThis.document
      else globalThis.document = previousDocument
      await connection.closeSession()
    }
  })

await checkAsync('Codex reuses an unchanged journal, backs off on transfer limits, and resumes on change', async () => {
  const connection = makeConnection()
  const sessionId = 'codex:large'
  const thread = { id: 'large', updatedAt: 1, status: { type: 'notLoaded' }, turns: [{
    id: 'turn', status: 'completed', model: 'from-turn', effort: 'high',
    items: [{ type: 'agentMessage', id: 'answer', text: 'first' }],
  }] }
  let revision = 'v1'
  let desktopHistoryRevision
  let transfers = 0
  let limited = false
  let pendingRead
  let closedTransfers = 0
  let streamId, onFrame, metadataPermission
  const permissions = [], modelEvents = []
  connection.options.onEvent = event => {
    if (event.type === 'session/permission') permissions.push(event.preset)
    if (event.type === 'session/model') modelEvents.push(event.current)
  }
  connection.core = {
    onEvent(listener) { onFrame = listener; return () => {} },
    async rpc(method, payload, signal) {
      if (method === 'codex.app.stream.open') streamId = payload.streamId
      if (method === 'codex.app.transfer.commit') {
        transfers++
        if (limited) throw Object.assign(new Error('Rate limited'), { code: 'RATE_LIMITED' })
        if (pendingRead) return new Promise(resolve => pendingRead(resolve))
        return { kind: 'inline', response: { thread, permissionPreset: 'workspace-write' } }
      }
      if (payload.method === 'thread/read') return {
        thread: { ...thread, turns: [] }, observedState: 'idle', historyRevision: revision,
        desktopHistoryRevision,
        ...(metadataPermission && { permissionPreset: metadataPermission }),
      }
      if (payload.method === 'model/list') return { data: [{ model: 'from-turn' }] }
      if (method === 'codex.app.transfer.close') closedTransfers++
      return {}
    },
  }
  const now = Date.now
  const timeout = globalThis.setTimeout
  const previousDocument = globalThis.document
  let clock = now()
  let scheduled
  Date.now = () => clock
  globalThis.document = { hidden: false }
  globalThis.setTimeout = (callback, delay) => { scheduled = { callback, delay } }
  const poll = async elapsed => {
    clock += elapsed
    const task = scheduled
    scheduled = undefined
    task.callback()
    await new Promise(resolve => setImmediate(resolve))
  }
  try {
    await connection.openSession(sessionId)
    await poll(120000)
    const models = await connection.sessionModels(sessionId)
    assert.equal(models.current.model, 'from-turn')
    assert.equal(models.current.reasoningEffort, 'high')
    assert.deepEqual(modelEvents, [models.current])
    assert.deepEqual(connection.codexTurnModel('large'), {}, 'observed settings must not override future turns')
    assert.equal(models.permissionPreset, 'workspace-write')
    assert.equal(transfers, 1)
    const settings = threadId => ({ event: 'codex.app.frame', data: { streamId, frame: {
      method: 'thread/settings/updated', params: { threadId, threadSettings: { model: 'external', effort: 'extended', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } } },
    } } })
    onFrame(settings('other'))
    assert.equal(modelEvents.length, 1)
    assert.deepEqual(permissions, ['workspace-write'])
    onFrame(settings('large'))
    assert.deepEqual(modelEvents.at(-1), { provider: 'codex', model: 'external', reasoningEffort: 'extended' })
    assert.deepEqual((await connection.sessionModels(sessionId)).current, modelEvents.at(-1))
    assert.equal((await connection.sessionModels(sessionId)).permissionPreset, 'danger-full-access')
    metadataPermission = 'read-only'
    await poll(2500)
    assert.deepEqual(permissions, ['workspace-write', 'danger-full-access', 'read-only'])
    assert.equal(transfers, 1)
    revision = 'v2'
    thread.turns[0].items[0].text = 'updated'
    limited = true
    for (const expected of [5000, 10000, 20000, 30000, 30000]) {
      await poll(scheduled.delay)
      assert.equal(scheduled.delay, expected)
    }
    assert.equal(transfers, 6) // No second full transfer via the compatibility fallback.
    limited = false
    await poll(scheduled.delay)
    assert.equal(scheduled.delay, 2500)
    assert.equal((await connection.history(sessionId))[0].text, 'updated')
    revision = undefined // An older Host still gets occasional full reads.
    await poll(2500)
    const legacyTransfers = transfers
    await poll(15000)
    assert.equal(transfers, legacyTransfers)
    await poll(60000)
    assert.equal(transfers, legacyTransfers + 1)
    // The rollout and turn index can settle at different times.
    revision = 'v3'
    thread.turns[0].status = 'interrupted'
    await poll(2500)
    const stale = transfers
    thread.turns[0].status = 'completed'
    await poll(10000)
    assert.equal(transfers, stale + 1)
    await poll(120000)
    assert.equal(transfers, stale + 1)
    // A separate desktop app may store the question without updating its ordinary rollout.
    const beforeDesktopQuestion = transfers
    desktopHistoryRevision = 'row-2'
    thread.turns[0].items.push({ type: 'agentMessage', id: 'ask', text: '请选择', delivery: 'async',
      questions: [{ title: '如何继续？', options: ['现在', '稍后'] }] })
    await poll(2500)
    assert.equal(transfers, beforeDesktopQuestion + 1)
    assert.equal((await connection.history(sessionId)).at(-1).codexAsyncQuestions[0].title, '如何继续？')
    await poll(120000)
    assert.equal(transfers, beforeDesktopQuestion + 1)
    let complete
    pendingRead = resolve => { complete = resolve }
    revision = 'v4'
    await poll(2500)
    const inFlight = transfers
    const beforeClose = closedTransfers
    await connection.closeSession()
    assert.equal(closedTransfers, beforeClose)
    complete({ kind: 'inline', response: { thread } })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(transfers, inFlight)
    assert.equal(closedTransfers, beforeClose + 1)
    assert.equal(scheduled, undefined)
  } finally {
    pendingRead = undefined
    Date.now = now
    globalThis.setTimeout = timeout
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
    await connection.closeSession()
  }
})

await checkAsync('direct selection releases the prior Codex listener even when the next subscription fails', async () => {
  const connection = makeConnection()
  const listeners = new Set(), opened = [], closed = []
  let thread
  connection.core = {
    onEvent(callback) { listeners.add(callback); return () => listeners.delete(callback) },
    async rpc(method, payload) {
      if (method === 'codex.app.stream.open') {
        if (payload.threadId === 'denied') throw Object.assign(new Error('Denied'), { code: 'FORBIDDEN' })
        opened.push(payload.streamId)
        thread = { id: payload.threadId, status: { type: 'idle' }, turns: [] }
      }
      if (method === 'codex.app.stream.close') closed.push(payload.streamId)
      if (payload.method === 'thread/read') return { thread }
      if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: { thread } }
      return {}
    },
  }
  try {
    await connection.openSession('codex:a')
    await connection.openSession('codex:b')
    assert.equal(listeners.size, 1)
    assert.deepEqual(closed, [opened[0]])
    assert.equal(connection.codexStream.streamId, opened[1])
    await assert.rejects(connection.openSession('codex:denied'), { code: 'FORBIDDEN' })
    assert.equal(connection.codexStream, undefined)
    assert.equal(listeners.size, 0)
    assert.deepEqual(closed, opened)
  } finally { await connection.closeSession() }
})

await checkAsync('leaving during Codex stream authorization releases the late stream without delaying navigation', async () => {
  let finishOpen
  let closed = 0
  let removed = 0
  const remote = new CodexRemoteClient({
    onEvent() { return () => { removed++ } },
    async rpc(method) {
      if (method === 'codex.app.stream.open') return new Promise(resolve => { finishOpen = resolve })
      assert.equal(method, 'codex.app.stream.close')
      closed++
    },
  })
  const controller = new AbortController()
  const pending = remote.subscribe('test', () => {}, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(removed, 1)
  assert.equal(closed, 0)
  finishOpen({})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closed, 1)
})

await checkAsync('rejected Codex prompt keeps one session notice and the connection can retry', async () => {
  const events = []
  const connection = makeConnection()
  const session = 'codex:draft'
  connection.currentSessionId = session
  connection.newCodexThreads.add('draft')
  connection.codexStream = {}
  connection.options.onEvent = event => events.push(event)
  let reject = true
  let quotaReads = 0
  connection.core = { async rpc(_, request) {
    if (request.method === 'account/rateLimits/read') {
      quotaReads++
      return { rateLimits: { primary: { usedPercent: quotaReads === 1 ? 70 : 100 } } }
    }
    assert.equal(request.method, 'turn/start')
    if (reject) throw Object.assign(new Error('private'), { code: 'CODEX_USAGE_LIMIT_EXCEEDED' })
    return { turn: { id: 'new-turn' } }
  } }
  assert.equal((await connection.accountQuota(session)).windows[0].remainingPercent, 30)
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(connection.prompt(session, 'draft'), /订阅额度已用完/)
  assert.ok(events.some(event => event.type === 'quota-invalidated' && event.backend === 'codex'))
  assert.equal(quotaReads, 1, 'a closed quota panel should not fetch after a limit notice')
  assert.equal((await connection.backendAccountQuota('codex')).windows[0].remainingPercent, 0)
  const messages = await connection.history(session)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].noticeKind, 'codex-usage-limit')
  assert.equal(events.findLast(event => event.message)?.message.id, messages[0].id)
  await connection.accountQuota(session)
  assert.equal(quotaReads, 2, 'opening the same failure in history must not invalidate the current balance')
  assert.deepEqual(connection.withRejectedPrompt('codex:other', []), [])
  reject = false
  await connection.prompt(session, 'draft')
  assert.deepEqual(connection.withRejectedPrompt(session, []), [])
  assert.equal(connection.codexTurnByThread.get('draft'), 'new-turn')
})

await checkAsync('Codex model catalog follows every page for new mobile sessions', async () => {
  const calls = []
  const pages = [
    { data: [{ model: 'gpt-first', displayName: 'First' }], nextCursor: 'page-2' },
    { data: [
      { id: 'gpt-second', displayName: 'Second', description: 'Second page', supportedReasoningEfforts: [
        { reasoningEffort: 'low', description: 'Fast' }, { reasoningEffort: 'high' },
      ], defaultReasoningEffort: 'high', serviceTiers: [
        {id:'priority', name:'Fast', description:'1.5x speed, increased usage'}, null, {id:''},
      ] },
      { model: 'gpt-first', displayName: 'Duplicate' },
      { model: 'gpt-hidden', hidden: true },
    ], nextCursor: null },
  ]
  const codex = new CodexRemoteClient({
    async rpc(method, envelope) {
      calls.push([method, envelope])
      return pages.shift()
    },
  })
  const result = await codex.models()
  assert.deepEqual(toCodexModelOptions(result), [
    { id: 'gpt-first', name: 'First' },
    { id: 'gpt-second', name: 'Second', description: 'Second page',
      serviceTiers: [{id:'priority', name:'Fast', description:'1.5x speed, increased usage'}], reasoning: {
      efforts: [{ id: 'low', name: 'low', description: 'Fast' }, { id: 'high', name: 'high' }],
      defaultEffort: 'high',
    } },
  ])
  assert.equal(toCodexModelOptions(result, false)[1].serviceTiers, undefined)
  assert.deepEqual(calls, [
    ['codex.app.call', { method: 'model/list', params: { limit: 100, includeHidden: false } }],
    ['codex.app.call', { method: 'model/list', params: { limit: 100, includeHidden: false, cursor: 'page-2' } }],
  ])
})

await checkAsync('Codex standard speed clears the previous tier on a direct turn and inherits observed settings until selected', async () => {
  const connection = makeConnection()
  connection.state = 'connected'
  connection.features = {capabilities:['xw.codex.service-tier.v1']}
  connection.currentSessionId = 'codex:speed'
  connection.codexStream = {}
  connection.core = { async rpc(_rpc, {method, params}) {
    switch (method) {
      case 'model/list': return {data:[{model:'native-model', serviceTiers:[{id:'priority',name:'Fast'}]}]}
      case 'thread/read': return {thread:{id:'speed', model:'native-model', reasoningEffort:'high', serviceTier:'priority'}}
      case 'thread/resume': return {}
      case 'turn/start':
        assert.equal(params.serviceTier, null)
        assert.equal(params.model, 'native-model')
        assert.equal(params.effort, 'high')
        return {turn:{id:'standard-turn'}}
      default: throw new Error(method)
    }
  } }
  const picker = await connection.sessionModels('codex:speed')
  assert.equal(picker.current.serviceTier, 'priority')
  assert.equal(connection.codexTurnModel('speed').serviceTier, undefined)
  await connection.selectModel('codex:speed', {...picker.current, serviceTier:null})
  connection.newCodexThreads.add('speed')
  await connection.prompt('codex:speed', 'hello')
})

await checkAsync('DSH handoff requires an explicit live agent on the same native session and workspace', async () => {
  const connection = makeConnection()
  connection.core = {}
  const source = { sessionId: 's', cwd: 'D:\\Project\\demo', running: false }
  let rows = []
  connection.alpha = {
    workspaceList: async () => ({ items: [], archivedSessionIds: [] }),
    sessionList: async () => rows,
  }
  for (const [flag, expected] of [[true, true], [false, false], ['true', false], [undefined, false]]) {
    rows = [{ ...source, cwd: 'd:/project/demo/', agentAvailable: flag }, { sessionId: 'other', agentAvailable: true }]
    const { sessions } = await connection.listBackendCatalog('harness')
    assert.equal(hasHarnessAgent(source, sessions), expected)
  }
  const live = { ...source, agentAvailable: true }
  assert.equal(hasHarnessAgent(source, [{ ...live, cwd: 'D:\\elsewhere' }]), false)
  assert.equal(hasHarnessAgent(source, [{ ...live, backend: 'codex' }]), false)
  assert.equal(hasHarnessAgent({ ...source, backend: 'claude' }, [live]), false)
})

await checkAsync('DSH titles reach open and background rows through metadata, even when a directory read overlaps a rename', async () => {
  const connection = makeConnection()
  const events = []
  connection.options.onEvent = event => events.push(event)
  connection.core = {}
  let rows = []
  connection.alpha = {
    workspaceList: async () => ({ items: [], archivedSessionIds: [] }),
    sessionList: async () => rows,
  }
  const read = async () => (await connection.listBackendCatalog('harness')).sessions.map(row => row.title)
  const frame = (id, title, seq) => connection.handleFrame({ rpcId: '', payload: {
    type: 'session/event', sessionId: id, event: { type: 'session/title', data: { title }, seq },
  } })
  // The global control baseline and live follow can arrive before the first directory read.
  frame('open', 'Native generated title', 12)
  connection.handleFrame({ rpcId: '', payload: {
    type: 'session/projection', sessionId: 'background', key: 'sessionTitle', value: { title: 'Background title' }, seq: 8,
  } })
  rows = [{ sessionId: 'open', title: 'Untitled session' }, { sessionId: 'background', projections: { asOfSeq: 6, values: { title: 'Old' } } }]
  assert.deepEqual(await read(), ['Native generated title', 'Background title'])
  assert.deepEqual(events.map(e => [e.sessionId, e.title]), [['open', 'Native generated title'], ['background', 'Background title']])
  frame('open', 'Stale replay', 10)
  assert.equal(events.length, 2)
  rows = [{ sessionId: 'open', title: 'Stale list label', projections: { asOfSeq: 12 } }]
  assert.deepEqual(await read(), ['Native generated title'])
  // Independent DSH writers can advance just the persisted title, leaving the live list cursor behind.
  rows = [{ sessionId: 'open', projections: { asOfSeq: 9, values: { xwTitleAsOfSeq: 14, title: 'External title' } } }]
  assert.deepEqual(await read(), ['External title'])
  rows = [{ sessionId: 'open', title: 'Untitled session', projections: { asOfSeq: 15, values: { title: { title: 'New via catalog' } } } }]
  assert.deepEqual(await read(), ['New via catalog'])
  // Legacy Hosts omit the revision; a response started before the rename cannot undo it.
  let release
  connection.alpha.sessionList = () => new Promise(resolve => { release = resolve })
  const pending = read()
  frame('open', 'Edited during read', 16)
  release([{ sessionId: 'open', title: 'Old catalog title' }])
  assert.deepEqual(await pending, ['Edited during read'])
  // A simultaneous turn event changes activity while the directory carries a new title and pin.
  const prior = [{ sessionId: 'open', title: 'Old', running: true }]
  const incoming = [{ sessionId: 'open', title: 'New', running: false, pinned: true }]
  const merged = reconcileSessionActivity(prior, incoming, new Map([['open', { activity: true }]]))
  assert.equal(merged[0].title, 'New')
  assert.equal(merged[0].running, true)
  assert.equal(merged[0].pinned, true)
})

await checkAsync('DSH reopens cwd-only sessions in their directory and never sends a display workspace ID to the Host', async () => {
  const connection = makeConnection()
  const calls = []
  connection.core = {}
  connection.alpha = {
    async workspaceList() { return { items: [{ workspaceId: 'official', path: 'D:\\Team', sessionIds: ['linked'] }], archivedSessionIds: ['archived'] } },
    async sessionList() { return [
      { sessionId: 'linked', cwd: 'D:\\Other' }, { sessionId: 'same', cwd: 'd:/team/' },
      { sessionId: 'old', cwd: 'D:\\Unregistered' }, { sessionId: 'sibling', cwd: 'd:/UNREGISTERED/' },
      { sessionId: 'archived', cwd: '/archive' }, { sessionId: 'default' },
    ] },
    async workspaceCreate() { throw Object.assign(new Error('unsupported'), {code:'METHOD_NOT_FOUND'}) },
    async sessionCreate(id, cwd) { calls.push([id,cwd]); return { sessionId: 'created' } },
  }
  const {workspaces,sessions} = await connection.listBackendCatalog('harness')
  assert.equal(workspaces.length, 2)
  assert.deepEqual(workspaces[0].sessionIds, ['linked','same'])
  const directory = workspaces[1]
  assert.deepEqual(directory.sessionIds, ['old','sibling'])
  assert.equal(directory.title, 'Unregistered')
  assert.equal(sessions.find(s=>s.sessionId==='old').workspaceId, directory.workspaceId)
  assert.equal(sessions.find(s=>s.sessionId==='default').workspaceId, undefined)
  const newSession = await connection.createSession({ backend:'harness', cwd:directory.path })
  assert.equal(newSession.workspaceId, directory.workspaceId)
  assert.equal(newSession.cwd, directory.path)
  await connection.createSession({ workspaceId:directory.workspaceId })
  const matched = await connection.createSession({ backend:'harness', cwd:'d:/team/' })
  assert.equal(matched.workspaceId, 'official')
  await connection.createSession({ workspaceId:'official' })
  await connection.createSession()
  await connection.createSession({ backend:'harness', workspaceId:'claude:shared' })
  await connection.createSession({ backend:'harness', workspaceId:'codex:shared' })
  assert.deepEqual(calls, [[undefined,directory.path],[undefined,directory.path],['official',undefined],['official',undefined],[undefined,undefined],
    ['claude:shared',undefined],['codex:shared',undefined]])
})

await checkAsync('DSH falls back to the workspace baseline only for explicit missing gateway methods', async () => {
  const { HarnessAlphaClient } = await import(new URL('../vendor/client-core/harness-alpha-client.ts', lib))
  const connection = makeConnection()
  connection.core = {}
  const alpha = connection.alpha = new HarnessAlphaClient(connection.core)
  const calls = []
  let code
  alpha.gateway = {
    async call(endpoint, {args}) {
      calls.push([endpoint, args.request])
      if (endpoint === 'workspace/create') return {ok:false, error:{code, message:'workspace request failed'}}
      if (endpoint === 'session/create') return {ok:true, value:{sessionId:'created'}}
      throw new Error(endpoint)
    },
    async *open(endpoint) {
      calls.push([endpoint])
      yield {type:'baseline', value:{items:[{path:'D:\\Project', workspaceId:'known'}]}}
    },
  }
  const create = cwd => connection.createSession({backend:'harness', cwd})
  for (code of ['METHOD_NOT_FOUND', 'gateway/method-unavailable', 'gateway/definition-unavailable',
    'gateway/invocation-unavailable', 'ENDPOINT_NOT_ALLOWED', 'TYPERT_ENDPOINT_NOT_ALLOWED']) {
    const session = await create('d:/project/')
    assert.equal(session.workspaceId, 'known', code)
    assert.deepEqual(calls.splice(0), [
      ['workspace/create', {path:'d:/project/'}], ['workspace/follow'], ['session/create', {workspaceId:'known'}],
    ])
  }
  await create('/unregistered')
  assert.deepEqual(calls.splice(0), [
    ['workspace/create', {path:'/unregistered'}], ['workspace/follow'], ['session/create', {cwd:'/unregistered'}],
  ])
  for (code of ['PERMISSION_DENIED', 'RPC_TIMEOUT', 'internal']) {
    await assert.rejects(create('/unregistered'))
    assert.deepEqual(calls.splice(0), [['workspace/create', {path:'/unregistered'}]], code)
  }
})

await checkAsync('DSH links chosen directories to native workspaces before creating a session and never retries a failed creation', async () => {
  const connection = makeConnection()
  connection.core = {}
  const calls = []
  connection.alpha = {
    async workspaceCreate(path) {
      calls.push(path)
      return { workspace: { workspaceId:'native', path }, created:true }
    },
    async sessionCreate(id, cwd) {
      calls.push([id,cwd])
      return { sessionId:'new' }
    },
  }
  const session = await connection.createSession({ backend:'harness', cwd:'/project' })
  assert.equal(session.workspaceId, 'native')
  assert.equal(session.cwd, '/project')
  assert.deepEqual(calls, ['/project',['native',undefined]])
  connection.alpha.workspaceCreate = async () => { throw new Error('permission denied') }
  await assert.rejects(connection.createSession({ backend:'harness', cwd:'/other' }))
  connection.alpha.workspaceCreate = async () => {
    connection.core = {}
    return { workspace: { workspaceId:'stale' } }
  }
  await assert.rejects(connection.createSession({ backend:'harness', cwd:'/other' }))
  assert.equal(calls.length, 2)
})

await checkAsync('Creating and forking detach a pending catalog read before refreshing the sidebar', async () => {
  for (const action of ['create', 'fork']) {
    const connection = makeConnection()
    const thread = { id: 'new', name: 'New', cwd: '/project', updatedAt: 100 }
    let release
    connection.core = { async rpc(method, { method: command }) {
      if (action === 'fork' && method.startsWith('codex.app.transfer.')) {
        return method === 'codex.app.transfer.commit' ? { kind: 'inline', response: { thread } } : {}
      }
      assert.equal(method, 'codex.app.call')
      if (command === 'project/list') return { data: [] }
      if (command === 'thread/list') {
        if (!release) return new Promise(resolve => { release = () => resolve({ data: [] }) })
        return { data: [thread] }
      }
      assert.equal(command, 'thread/start')
      return { thread }
    } }
    const read = () => connection.listBackendCatalog('codex')
    const stale = read()
    assert.equal(read(), stale, 'simultaneous readers normally share one request')
    if (action === 'create') await connection.createSession({ backend: 'codex', cwd: thread.cwd })
    else await connection.forkSession('codex:original')
    const fresh = read()
    assert.notEqual(fresh, stale)
    assert.equal((await fresh).sessions[0].sessionId, 'codex:new')
    release()
    await stale
    assert.equal(connection.lastCatalogs.get('codex').sessions[0].sessionId, 'codex:new')
    assert.equal(connection.codexCatalogCache.catalog.sessions[0].sessionId, 'codex:new')
  }
})

await checkAsync('Codex picker warms once per authenticated connection and refreshes cached choices without reading history', async () => {
  const first = makeConnection()
  first.features = { capabilities: ['codex.appserver.v1'] }
  let listCalls = 0, unexpectedReads = 0, release
  first.core = { async rpc(_method, { method }) {
    if (method === 'thread/list') return { data: [
      { id: 'one', cwd: '/repo', model: 'external', reasoningEffort: 'extended', serviceTier: null },
      { id: 'two', cwd: '/repo', model: 'standard' },
    ] }
    if (method === 'project/list') return { data: [] }
    if (method === 'model/list') {
      listCalls++
      return new Promise(resolve => { release = model => resolve({ data: [{ model }] }) })
    }
    unexpectedReads++
    throw new Error(method)
  } }
  await first.listBackendCatalog('codex')
  assert.equal(listCalls, 1, 'preload as soon as Codex sessions are visible')
  let snapshot
  const options = { alongsideHistory: true, onSnapshot(value) { snapshot = value } }
  const one = first.sessionModels('codex:one', options)
  const expected = { provider: 'codex', model: 'external', reasoningEffort: 'extended', serviceTier: null }
  assert.deepEqual(snapshot.current, expected, 'current model does not wait for model/list')
  const two = first.sessionModels('codex:two', options)
  assert.equal(snapshot.current.model, 'standard')
  assert.equal(listCalls, 1)
  release('standard')
  assert.deepEqual((await one).current, expected)
  assert.deepEqual((await two).current, { provider: 'codex', model: 'standard' })
  assert.deepEqual((await first.sessionModels('codex:one', options)).groups[0].models.map(m => m.id), ['standard'])
  assert.equal(listCalls, 1)
  assert.deepEqual(first.codexTurnModel('one'), {})
  first.codexModelCatalog.fetchedAt -= 61_000
  const refresh = first.sessionModels('codex:one', options)
  assert.equal(listCalls, 2)
  assert.deepEqual(snapshot.groups[0].models.map(m => m.id), ['standard'])
  const manual = { provider: 'codex', model: 'standard' }
  await first.selectModel('codex:one', manual)
  release('updated')
  assert.deepEqual((await refresh).current, manual, 'in-flight refresh respects a new selection')
  assert.deepEqual((await refresh).groups[0].models.map(m => m.id), ['updated'])
  assert.equal(unexpectedReads, 0)

  const other = makeConnection('https://other.example')
  other.core = { async rpc() { return { data: [{ model: 'other-host' }] } } }
  const isolated = await other.sessionModels('codex:one', options)
  assert.deepEqual(snapshot.groups, [])
  assert.equal(isolated.current.model, '')
  assert.deepEqual(isolated.groups[0].models.map(m => m.id), ['other-host'])
})

await checkAsync('A newly created Codex session keeps its confirmed model and loads every picker option before its first turn', async () => {
  const connection = makeConnection()
  let pageCount = 0
  let readMetadata = false
  connection.core = { async rpc(method, { method: command, params }) {
    assert.equal(method, 'codex.app.call')
    if (command === 'thread/start') return {
      model: 'configured', reasoningEffort: 'high', thread: { id: 'new-on-mobile', cwd: '/project', turns: [] },
    }
    if (command === 'thread/read') {
      assert.equal(params.includeTurns, false)
      readMetadata = true
      return { thread: { id: params.threadId }, permissionPreset: 'workspace-write' }
    }
    assert.equal(command, 'model/list')
    pageCount++
    return params.cursor
      ? { data: [{ model: 'configured' }], nextCursor: null }
      : { data: [{ model: 'a' }, { model: 'b' }, { model: 'c' }], nextCursor: 'more' }
  } }
  const created = await connection.createSession({ backend: 'codex', workspaceId: 'claude:shared', cwd: '/project' })
  assert.equal(created.workspaceId, 'claude:shared')
  assert.equal(created.cwd, '/project')
  const picker = await connection.sessionModels(created.sessionId)
  assert.equal(readMetadata, true)
  assert.equal(pageCount, 2)
  assert.equal(picker.permissionPreset, 'workspace-write')
  assert.deepEqual(picker.current, { provider: 'codex', model: 'configured', reasoningEffort: 'high' })
  assert.deepEqual(picker.groups[0].models.map(m => m.id), ['a', 'b', 'c', 'configured'])
})

await checkAsync('mock project creation uses the selected backend for colliding workspace IDs and shared legacy directories', async () => {
  const { MockRemoteClient } = await import(new URL('../ui/mock-client.ts', lib))
  const client = new MockRemoteClient()
  client.connectedHost = { deviceId: 'host-studio' }
  const catalog = client.requireCatalog()
  const workspaceId = 'claude:shared'
  const projects = ['claude', 'harness', 'codex'].map(backend => ({
    workspaceId, backend, path: '/' + backend, title: 'same name', sessionIds: [],
  }))
  catalog.workspaces.push(...projects)
  const [claude, harness, codex, shared, custom] = await Promise.all([
    client.createSession({ workspaceId }),
    client.createSession({ backend: 'harness', workspaceId }),
    client.createSession({ backend: 'codex', workspaceId }),
    client.createSession({ backend: 'codex', workspaceId: 'ws-web' }),
    client.createSession({ backend: 'codex', cwd: '/new/project' }),
    assert.rejects(client.createSession({ backend: 'claude', workspaceId: 'missing' }), /工作区/),
  ])
  for (const [index, session] of [claude, harness, codex].entries()) {
    const project = projects[index]
    assert.equal(session.backend, project.backend)
    assert.equal(sessionBackendFromId(session.sessionId), project.backend)
    assert.equal(session.cwd, project.path)
    assert.deepEqual(project.sessionIds, [session.sessionId])
  }
  assert.equal(shared.backend, 'codex')
  const legacy = catalog.workspaces.find(item => item.workspaceId === 'ws-web')
  assert.equal(shared.cwd, legacy.path)
  assert.ok(legacy.sessionIds.includes(shared.sessionId))
  const customProject = catalog.workspaces.find(item => item.workspaceId === custom.workspaceId)
  assert.equal(customProject.backend, 'codex')
  assert.equal(customProject.path, '/new/project')
  assert.deepEqual(customProject.sessionIds, [custom.sessionId])
})

await checkAsync('reopening Codex validates the journal before reusing a settled transcript', async () => {
  const connection = makeConnection()
  const snapshots = []
  connection.options.onEvent = event => { if (event.type === 'session/transcript') snapshots.push(event) }
  let revision = 'v1', state = 'idle', deny = false
  let fullReads = 0, metadataReads = 0, subscriptions = 0
  const thread = {id:'peer', status:{type:'notLoaded'}, turns:[]}
  connection.core = {
    onEvent() { return () => {} },
    async rpc(method, payload) {
      if (method === 'codex.app.stream.open') subscriptions++
      if (method === 'codex.app.transfer.commit') {
        fullReads++
        if (deny) throw Object.assign(new Error('denied'), {code:'FORBIDDEN'})
        return {kind:'inline', response:{thread, observedState:state}}
      }
      if (payload.method === 'thread/read') {
        metadataReads++
        if (deny) throw Object.assign(new Error('denied'), {code:'FORBIDDEN'})
        return {thread:{...thread, turns:[]}, observedState:state, historyRevision:revision}
      }
      return {}
    },
  }
  const reopen = async () => {
    await connection.closeSession()
    await connection.openSession('codex:peer')
  }
  try {
    await reopen()
    await reopen()
    assert.deepEqual([subscriptions, metadataReads, fullReads], [2,2,1])
    assert.deepEqual(snapshots.map(event => event.openingHistory), [true,true])
    revision = 'v2'
    await reopen()
    assert.equal(fullReads, 2)
    state = 'active'
    await reopen()
    state = 'idle'
    await reopen()
    assert.equal(fullReads, 4)
    revision = undefined
    await reopen()
    await reopen()
    assert.equal(fullReads, 6)
    revision = 'v3'
    await reopen()
    deny = true
    await assert.rejects(reopen(), /denied/)
    assert.equal(connection.historyCache.has('codex:peer'), false)
  } finally {
    await connection.closeSession()
  }
})

await checkAsync('Harness opens one correctly sized follow and discards late history across A-B-A switches', async () => {
  const connection = makeConnection()
  const reads = []
  const page = {events:[], hasMore:false}
  let finish
  connection.alpha = {
    async sessionHistory(id, before, limit) {
      reads.push([id, limit])
      if (reads.length === 1) await new Promise(resolve => { finish = resolve })
      return page
    },
  }
  const delayed = connection.openSession('a', {limit:200})
  await connection.closeSession()
  await connection.openSession('b', {limit:200})
  await connection.closeSession()
  await connection.openSession('a', {limit:200})
  await connection.history('a', {limit:200})
  const fresh = connection.historyCache.get('a')
  finish()
  await assert.rejects(delayed, {name:'AbortError'})
  assert.equal(connection.historyCache.get('a'), fresh)
  assert.deepEqual(reads, [['a',200], ['b',200], ['a',200]])
  await connection.closeSession()
  connection.alpha.sessionHistory = async () => { throw Object.assign(new Error('denied'), {code:'FORBIDDEN'}) }
  await assert.rejects(connection.openSession('a', {limit:200}), /denied/)
  await assert.rejects(connection.history('a', {limit:200}), /denied/)
})

await checkAsync('Codex decodes split UTF-8 directly and rejects non-canonical transfer chunks', async () => {
  const { CODEX_APP_TRANSFER_CHUNK_BYTES: size } = await import(new URL('../vendor/protocol/index.ts', lib))
  const prefix = '{"thread":{"id":"example","preview":"'
  const text = 'a'.repeat(size - prefix.length - 1) + '中文'
  const body = Buffer.from(prefix + text + '"}}')
  const read = async (bytes, corrupt = data => data) => {
    let closed = false
    const client = new CodexRemoteClient({
      async rpc(method, { transferId, index }) {
        if (method === 'codex.app.transfer.commit') return { transferId, kind: 'chunked',
          totalBytes: bytes.length, totalChunks: Math.ceil(bytes.length / size) }
        if (method === 'codex.app.transfer.read') {
          const data = bytes.subarray(index * size, (index + 1) * size).toString('base64')
          return { transferId, index, data: corrupt(data) }
        }
        if (method === 'codex.app.transfer.close') closed = true
        return {}
      },
    })
    try { return await client.history('example') }
    finally { assert.equal(closed, true) }
  }
  assert.equal((await read(body)).session.preview, text)
  // e31= decodes to the same bytes as e30= but has nonzero padding bits.
  for (const invalid of ['e31=', 'e30', 'e30=\n', 'AAAA', '!!!!']) {
    await assert.rejects(read(Buffer.from('{}'), () => invalid), { code: 'INVALID_MESSAGE' })
  }
})

await checkAsync('leaving a display history cancels the pending Host response before commit and handles a late allocation', async () => {
  for (const acknowledged of [true, false]) {
    const controller = new AbortController()
    const pending = Promise.withResolvers()
    const started = Promise.withResolvers()
    const closes = []
    const client = new CodexRemoteClient({
      async rpc(method, { transferId }) {
        if (method === 'codex.app.transfer.commit') {
          started.resolve(transferId)
          return pending.promise
        }
        if (method === 'codex.app.transfer.close') {
          closes.push(transferId)
          return { closed: acknowledged }
        }
        return {}
      },
    })
    const read = client.displayHistory('example', controller.signal)
    const id = await started.promise
    controller.abort()
    await assert.rejects(read, { name: 'AbortError' })
    assert.deepEqual(closes, [id])
    pending.resolve({ kind: 'inline', response: {} })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(closes, acknowledged ? [id] : [id, id])
  }
})

await checkAsync('Codex uses the Host display projection only for a negotiated version', async () => {
  const { projectCodexHistoryView } = await import(new URL('../vendor/client-core/codex-client.ts', lib))
  const thread = { id: 'example', status: { type: 'idle' }, turns: [{ id: 'turn', status: 'completed', items: [
    { type: 'userMessage', id: 'q', content: [{ type: 'text', text: '看一下' }, { type: 'image', url: 'data:image/png;base64,YWJj' }] },
    { type: 'commandExecution', id: 'run', command: '查看', aggregatedOutput: 'a'.repeat(300000) },
    { type: 'agentMessage', id: 'a', text: '完成' },
  ] }] }
  const raw = { thread, observedState: 'idle', permissionPreset: 'workspace-write' }
  const projected = JSON.parse(JSON.stringify(projectCodexHistoryView(raw)))
  const transcripts = []
  for (const displayHistoryVersion of [undefined, 1, 2]) {
    const connection = makeConnection()
    const requests = []
    connection.options.onEvent = event => { if (event.type === 'session/transcript') transcripts.push(event.messages) }
    connection.core = {
      onEvent() { return () => {} },
      async rpc(method, payload) {
        if (payload.method === 'thread/read') return { ...raw, displayHistoryVersion, thread: { ...thread, turns: [] } }
        if (method === 'codex.app.transfer.chunk') requests.push(JSON.parse(Buffer.from(payload.data, 'base64')))
        if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: displayHistoryVersion === 1 ? projected : raw }
        return {}
      },
    }
    try {
      await connection.openSession('codex:example')
      assert.deepEqual(requests, [displayHistoryVersion === 1
        ? { method: 'dsh/threadDisplayHistory', params: { threadId: 'example', version: 1 } }
        : { method: 'thread/read', params: { threadId: 'example', includeTurns: true } }])
    } finally { await connection.closeSession() }
  }
  assert.equal(transcripts.length, 3)
  assert.equal(transcripts[0].at(-1).text, '完成')
  assert.deepEqual(transcripts[1], transcripts[0])
  assert.deepEqual(transcripts[2], transcripts[0])

  const receive = (response, revision) => new CodexRemoteClient({
    async rpc(method) { return method === 'codex.app.transfer.commit' ? { kind: 'inline', response } : {} },
  }).displayHistory('example', undefined, revision)
  const revision = 'a'.repeat(64)
  const unchanged = { ...projected, items: [], itemsRevision: revision, itemsUnchanged: true }
  for (const [reply, expected] of [[unchanged], [unchanged, 'b'.repeat(64)], [{ ...unchanged, items: projected.items }, revision],
    [{ ...unchanged, running: true }, revision], [{ ...projected, itemsRevision: 'invalid' }]]) {
    await assert.rejects(receive(reply, expected), { code: 'INVALID_MESSAGE' })
  }
  const cleared = await receive({ ...projected, permissionPreset: null })
  assert.equal('permissionPreset' in cleared, true)
  assert.equal(cleared.permissionPreset, undefined)
  const item = projected.items[0]
  for (const invalid of [{ sessionId: 'codex:other' }, { nativeRef: {} }, { images: [{ uri: 'https://example.invalid/photo' }] },
    { clipboardFiles: ['../example'] }, { usageLimit: { retryAtText: 'arbitrary diagnostics' } }]) {
    await assert.rejects(receive({ ...projected, items: [{ ...item, ...invalid }] }), { code: 'INVALID_MESSAGE' })
  }
  const usageLimit = { retryAtText: 'December 19th, 2026 10:00 AM' }
  const limited = await receive({ ...projected, items: [{ ...item, usageLimit }] })
  assert.deepEqual(limited.items[0].usageLimit, usageLimit)
})

await checkAsync('Codex conditional refresh preserves cached tools, updates settings and detects a silent write', async () => {
  const { projectCodexHistoryView } = await import(new URL('../vendor/client-core/codex-client.ts', lib))
  const connection = makeConnection()
  const id = 'codex:large'
  const thread = { id: 'large', status: { type: 'notLoaded' }, turns: [{ id: 't', status: 'completed', items: [
    { type: 'commandExecution', id: 'run', command: 'test', aggregatedOutput: 'output' },
    { type: 'agentMessage', id: 'a', text: 'first' },
  ] }] }
  const projected = projectCodexHistoryView({ thread, observedState: 'idle' })
  const first = 'a'.repeat(64), second = 'b'.repeat(64)
  const requests = [], transcripts = [], permissions = []
  let response = { ...projected, itemsRevision: first }
  let duringRead
  connection.options.onEvent = event => {
    if (event.type === 'session/transcript') transcripts.push(event.messages)
    if (event.type === 'session/permission') permissions.push(event.preset)
  }
  connection.core = {
    onEvent() { return () => {} },
    async rpc(method, payload) {
      if (payload.method === 'thread/read') return { thread: { ...thread, turns: [] }, observedState: 'unknown', displayHistoryVersion: 1 }
      if (method === 'codex.app.transfer.chunk') requests.push(JSON.parse(Buffer.from(payload.data, 'base64')).params.ifItemsRevision)
      if (method === 'codex.app.transfer.commit') {
        duringRead?.()
        return { kind: 'inline', response: structuredClone(response) }
      }
      return {}
    },
  }
  const timeout = globalThis.setTimeout, previousDocument = globalThis.document
  let scheduled
  globalThis.document = { hidden: false }
  globalThis.setTimeout = callback => { scheduled = callback }
  const refresh = async () => {
    connection.refreshCodexSelection()
    scheduled()
    await new Promise(resolve => setImmediate(resolve))
  }
  try {
    await connection.openSession(id)
    response = { ...projected, items: [], itemsUnchanged: true, itemsRevision: first, permissionPreset: 'read-only' }
    await refresh()
    assert.equal(transcripts.length, 1)
    assert.deepEqual(permissions, ['read-only'])
    assert.match((await connection.history(id))[0].toolOutput, /output/)
    response = { ...projected, itemsRevision: second, items: [projected.items[0], { ...projected.items[1], text: 'changed' }] }
    await refresh()
    assert.equal(transcripts.at(-1).at(-1).text, 'changed')
    connection.historyCache.delete(id)
    await refresh()
    assert.deepEqual(requests, [undefined, first, first, undefined])
    response = { ...response, items: [], itemsUnchanged: true }
    duringRead = () => assert.throws(() => connection.rejectCodexPrompt(id, {}))
    await refresh()
    assert.equal(requests.at(-1), second)
    assert.equal(transcripts.at(-1).at(-1).noticeKind, 'codex-usage-limit')
    assert.equal(connection.historyCache.get(id).codexItemsRevision, undefined)
  } finally {
    globalThis.setTimeout = timeout
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
    await connection.closeSession()
  }
})

await checkAsync('Codex reconciles a missed terminal event without reviving an orphaned turn', async () => {
  const connection = makeConnection()
  const events = []
  connection.options.onEvent = event => events.push(event)
  const turn = { id:'turn', status:'inProgress', items:[] }
  const thread = { id:'peer', status:{type:'notLoaded'}, turns:[turn] }
  let observedState = 'unknown'
  let fullReads = 0, desktopHistoryRevision = 'row-1'
  let notify, streamId, poll
  connection.core = {
    onEvent(callback) { notify = callback; return () => {} },
    async rpc(method, payload) {
      if (method === 'codex.app.stream.open') streamId = payload.streamId
      if (method === 'codex.app.transfer.commit') {
        fullReads++
        return {kind:'inline', response:{thread, observedState, externalTurnStatus:turn.status}}
      }
      if (payload.method === 'thread/read') return {thread:{...thread, turns:[]}, observedState, desktopHistoryRevision}
      return {}
    },
  }
  const timeout = globalThis.setTimeout
  const oldDocument = globalThis.document
  globalThis.document = { hidden:false }
  globalThis.setTimeout = callback => { poll = callback }
  const runPoll = async () => { poll(); await new Promise(resolve => setImmediate(resolve)) }
  const event = type => events.filter(item => item.type === type).at(-1)
  try {
    await connection.openSession('codex:peer')
    assert.equal(event('session/transcript').awaitingSync, 'pending')
    assert.equal(event('session/historyRevision'), undefined)
    assert.equal(event('session/updated').observedState, 'unknown')
    const send = (method, params) => notify({ event:'codex.app.frame', data:{streamId, frame:{method, params:{threadId:'peer', ...params}}} })
    send('turn/started', {turn})
    assert.equal(event('session/updated').running, true)
    observedState = 'active'
    desktopHistoryRevision = 'row-2'
    await runPoll()
    assert.equal(fullReads, 1) // The attached App Server supplies the new item over its own stream.
    observedState = 'unknown'
    // No turn/completed frame. The persisted row cannot confirm this is still live.
    await runPoll()
    assert.equal(event('session/updated').observedState, 'unknown')
    assert.equal(event('session/updated').running, false)
    assert.equal(connection.codexTurnByThread.has('peer'), false)
    assert.equal(event('assistant/done'), undefined)
    observedState = 'idle'
    turn.status = 'completed'
    turn.items = [{id:'answer', type:'agentMessage', phase:'final_answer', text:'Finished'}]
    await runPoll()
    assert.equal(event('session/updated').observedState, 'idle')
    assert.equal(event('session/transcript').messages.at(-1).text, 'Finished')
    assert.equal(event('session/historyRevision').revision, 'row-2')
  } finally {
    globalThis.setTimeout = timeout
    if (oldDocument === undefined) delete globalThis.document
    else globalThis.document = oldDocument
    await connection.closeSession()
  }
})

await checkAsync('joining a shared turn preserves its partial text and receives live controller changes', async () => {
  const connection = makeConnection()
  const events = []
  const thread = { id: 'thread', status: { type: 'active' }, turns: [
    { id: 'turn-1', status: 'inProgress', items: [{ id: 'answer', type: 'agentMessage', text: 'first ' }] },
  ] }
  const guest = { canRelease: false, canTakeOver: true, turnId: 'turn-1' }
  const owner = { canRelease: true, canSteer: true, turnId: 'turn-1' }
  let notify
  let streamId
  connection.options.onEvent = event => events.push(event)
  connection.core = {
    onEvent(callback) { notify = callback; return () => {} },
    async rpc(method, payload) {
      if (method === 'codex.app.stream.open') streamId = payload.streamId
      if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: { thread } }
      if (payload.method === 'thread/read') return { thread: { ...thread, turns: [] }, writeControl: guest }
      return {}
    },
  }
  const send = (method, params) => notify({ event: 'codex.app.frame', data: { streamId, frame: { method, params } } })
  await connection.openSession('codex:thread')
  try {
    send('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn-1', itemId: 'answer', delta: 'second' })
    assert.equal(events.filter(e => e.type === 'message/updated').at(-1).message.text, 'first second')
    send('dsh/writeControl/changed', { threadId: 'another-thread', writeControl: owner })
    assert.deepEqual(connection.lastWriteControl, guest)
    send('dsh/writeControl/changed', { threadId: 'thread', writeControl: owner })
    assert.deepEqual(events.filter(e => e.type === 'session/writeControl').at(-1).control, owner)
  } finally { await connection.closeSession() }
})

await checkAsync('Codex status-only endings clear stale controls, approvals and questions without claiming unloaded work finished', async () => {
  const thread = { id: 'thread', status: { type: 'idle' }, turns: [] }
  const question = { handle: 'answer', canAnswer: true, questions: [
    { id: 'one', header: '', question: 'Continue?', isSecret: false, isOther: false },
  ] }
  for (const ending of ['idle', 'systemError', 'notLoaded', 'closed']) {
    const connection = makeConnection()
    const events = []
    let notify, streamId
    connection.options.onEvent = event => events.push(event)
    connection.core = {
      onEvent(callback) { notify = callback; return () => {} },
      async rpc(method, payload) {
        if (method === 'codex.app.stream.open') streamId = payload.streamId
        if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: { thread } }
        if (payload.method === 'thread/read') return { thread }
        return {}
      },
    }
    const emit = (method, params) => notify({ event:'codex.app.frame', data:{streamId, frame:{method, params:{threadId:'thread', ...params}}} })
    const observed = () => events.filter(e => e.type === 'session/observed').at(-1)?.state
    await connection.openSession('codex:thread')
    try {
      emit('turn/started', { turn: { id:'t1', items:[] } })
      emit('dsh/writeControl/changed', { writeControl: { turnId: 't1', canRelease: true, canSteer: true } })
      emit('item/commandExecution/requestApproval', { turnId:'t1', requestHandle:'a1' })
      assert.equal(observed(), 'waitingApproval')
      emit('serverRequest/resolved', {})
      assert.equal(observed(), 'active')
      emit('item/fileChange/requestApproval', { turnId:'t1', requestHandle:'a2' })
      emit('dsh/question/changed', { request: question })
      assert.equal(observed(), 'waitingInput')
      emit('thread/closed', { threadId:'unrelated' })
      assert.equal(connection.codexQuestion('codex:thread').handle, 'answer')
      if (ending === 'closed') emit('thread/closed', {})
      else emit('thread/status/changed', {status:{type:ending}})
      const lost = ending === 'closed' || ending === 'notLoaded'
      assert.equal(observed(), lost ? 'unknown' : 'idle')
      assert.equal(events.filter(e => e.type === 'assistant/done').length, lost ? 0 : 1)
      assert.equal(connection.codexQuestion('codex:thread'), undefined)
      assert.equal(connection.lastWriteControl?.turnId, undefined)
      assert.equal(connection.codexTurnByThread.has('thread'), false)
      await assert.rejects(connection.cancel('codex:thread'), /已变化/)
      emit('turn/started', {turn:{id:'t2', items:[]}})
      emit('dsh/question/changed', { request: question })
      emit('turn/completed', {turn:{id:'t1', status:'completed', items:[]}})
      assert.equal(connection.codexQuestion('codex:thread').handle, 'answer')
      emit('dsh/question/changed', { request:null })
      assert.equal(observed(), 'active', 'an approval from the old turn cannot revive')
    } finally { await connection.closeSession() }
  }
})

await checkAsync('Codex stream handles a terminal quota before start acknowledgement without interrupting the next turn', async () => {
  const events = []
  const connection = makeConnection()
  connection.options.onEvent = event => events.push(event)
  const error = { codexErrorInfo: 'usageLimitExceeded', message: 'test limit' }
  const thread = { id: 'thread', status: { type: 'idle' }, turns: [] }
  let notify
  let streamId
  let prompts = 0
  const sendFrame = (method, params) => notify({ event: 'codex.app.frame', data: { streamId, frame: { method, params } } })
  connection.core = {
    onEvent(callback) { notify = callback; return () => {} },
    async rpc(method, payload) {
      if (method === 'codex.app.stream.open') streamId = payload.streamId
      if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: { thread } }
      if (payload.method === 'thread/read') return { thread }
      if (payload.method === 'turn/start') {
        prompts++
        const id = 'turn-' + prompts
        sendFrame('turn/started', { threadId: thread.id, turn: { id, status: 'inProgress', items: [] } })
        if (prompts === 1) {
          const params = { threadId: thread.id, turnId: id, error }
          sendFrame('error', { ...params, willRetry: true })
          assert.equal(events.some(event => event.message?.noticeKind === 'codex-usage-limit'), false)
          sendFrame('error', { ...params, willRetry: false })
        }
        return { turn: { id } }
      }
      return {}
    },
  }
  await connection.openSession('codex:thread')
  try {
    await connection.prompt('codex:thread', 'first')
    assert.equal(events.filter(event => event.type === 'assistant/done' && event.failed).length, 1)
    assert.equal(events.filter(event => event.type === 'session/observed').at(-1).state, 'idle')
    assert.equal(connection.codexTurnByThread.has('thread'), false)
    sendFrame('turn/completed', { threadId: thread.id, turn: { id: 'turn-1', status: 'failed', error } })
    assert.equal(events.filter(event => event.type === 'assistant/done' && event.failed).length, 1)
    await connection.prompt('codex:thread', 'manual retry')
    sendFrame('turn/completed', { threadId: thread.id, turn: { id: 'turn-1', status: 'failed', error } })
    assert.equal(connection.codexTurnByThread.get('thread'), 'turn-2')
    assert.equal(events.filter(event => event.type === 'session/observed').at(-1).state, 'active')
    const notices = events.filter(event => event.message?.noticeKind === 'codex-usage-limit')
    assert.deepEqual([...new Set(notices.map(event => event.message.id))], ['codex:thread:turn-1:usage-limit'])
    assert.equal(events.filter(event => event.type === 'error').length, 0)
    assert.equal(prompts, 2)
    const quotaChanges = () => events.filter(event => event.type === 'quota-invalidated' && event.backend === 'codex').length
    const before = quotaChanges()
    const complete = { threadId: thread.id, turn: { id: 'turn-2', status: 'completed', items: [] } }
    sendFrame('turn/completed', complete)
    sendFrame('turn/completed', complete)
    assert.equal(quotaChanges(), before + 1, 'successful turns invalidate the account cache once')
    await connection.prompt('codex:thread', 'another turn')
    sendFrame('turn/completed', { threadId: thread.id, turn: { id: 'turn-3', status: 'failed', error: { message: 'reply failed' } } })
    assert.deepEqual(events.filter(event => event.type === 'error'), [{ type: 'error', message: 'reply failed' }])
  } finally {
    await connection.closeSession()
  }
})

check('MuxFrameMapper emits reasoning deltas with kind=reasoning and keeps text apart', () => {
  const mapper = new MuxFrameMapper()
  const event = (seq, type, data) => ({ rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type, seq, time: seq, data } } })
  assert.deepEqual(
    mapper.map(event(1, 'assistant/chunk', { chunk: { type: 'reasoning-delta', text: 'why' } })),
    [{ type: 'assistant/delta', sessionId: 's1', text: 'why', kind: 'reasoning' }],
  )
  assert.deepEqual(
    mapper.map(event(2, 'assistant/chunk', { chunk: { type: 'text-delta', text: 'answer' } })),
    [{ type: 'assistant/delta', sessionId: 's1', text: 'answer', kind: 'text' }],
  )
  // Final message repeats exactly what was streamed: only `done`, no duplicate.
  assert.deepEqual(
    mapper.map(event(3, 'assistant/message', {
      message: { content: [{ type: 'reasoning', text: 'why' }, { type: 'text', text: 'answer' }] },
    })),
    [{ type: 'assistant/done', sessionId: 's1' }],
  )
})

check('MuxFrameMapper adds reasoning-only final messages without mixing text', () => {
  const mapper = new MuxFrameMapper()
  const events = mapper.map({
    rpcId: '',
    payload: {
      type: 'session/event',
      sessionId: 's1',
      event: {
        type: 'assistant/message',
        seq: 4,
        time: 40,
        data: { message: { content: [{ type: 'reasoning', text: 'deep thought' }] } },
      },
    },
  })
  assert.deepEqual(events, [
    {
      type: 'message/added',
      sessionId: 's1',
      message: { id: 's1:e4', role: 'assistant', text: '', reasoning: 'deep thought', createdAt: 40, completedAt: 40 },
    },
    { type: 'assistant/done', sessionId: 's1' },
  ])
})

check('MuxFrameMapper emits message/added for a final message not seen as deltas', () => {
  const mapper = new MuxFrameMapper()
  const events = mapper.map({
    rpcId: '',
    payload: { type: 'session/event', sessionId: 's1', event: { type: 'user/message', seq: 9, time: 90, data: { message: { content: [{ type: 'text', text: 'ping' }] } } } },
  })
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'message/added')
  assert.deepEqual(events[0].message, { id: 's1:e9', role: 'user', text: 'ping', createdAt: 90 })
})

check('MuxFrameMapper maps tool call/result into added/updated rows', () => {
  const mapper = new MuxFrameMapper()
  const added = mapper.map({
    rpcId: '',
    payload: {
      type: 'session/event',
      sessionId: 's1',
      event: { type: 'tool/call', seq: 5, time: 50, data: { callId: 'c9', name: 'shell', arguments: { cmd: 'ls' } } },
      view: { for: 'call', view: { title: 'Run shell', kind: 'exec', card: 'terminal', description: 'list files' } },
    },
  })
  assert.equal(added.length, 1)
  assert.equal(added[0].type, 'message/added')
  assert.equal(added[0].message.toolState, 'running')
  assert.equal(added[0].message.toolCard, 'terminal')
  assert.equal(added[0].message.toolInput, '{"cmd":"ls"}')
  assert.equal(added[0].message.toolDetail, 'list files')
  const updated = mapper.map({
    rpcId: '',
    payload: {
      type: 'session/event',
      sessionId: 's1',
      event: {
        type: 'tool/result',
        seq: 6,
        time: 60,
        data: { callId: 'c9', message: { content: [{ type: 'text', text: 'a.txt' }] } },
      },
      view: { for: 'result', view: { title: 'Run shell', card: 'terminal' } },
    },
  })
  assert.equal(updated.length, 1)
  assert.equal(updated[0].type, 'message/updated')
  assert.equal(updated[0].message.id, 's1:t5')
  assert.equal(updated[0].message.toolState, 'completed')
  assert.equal(updated[0].message.toolKind, 'exec')
  assert.equal(updated[0].message.text, 'Run shell')
  assert.equal(updated[0].message.toolCard, 'terminal')
  assert.equal(updated[0].message.toolInput, '{"cmd":"ls"}')
  assert.equal(updated[0].message.toolOutput, 'a.txt')
})

check('MuxFrameMapper reports stream failures and ignores approval/question frames', () => {
  const mapper = new MuxFrameMapper()
  const error = mapper.map({ rpcId: '', payload: { type: 'stream/closed', reason: 'failed', error: { code: 'X', message: 'stream died' } } })
  assert.deepEqual(error, [{ type: 'error', message: 'stream died' }])
  assert.deepEqual(mapper.map({ rpcId: 'r1', payload: { type: 'approval/requested', sessionId: 's1', approvalId: 'r1' } }), [])
  assert.deepEqual(mapper.map({ rpcId: 'r2', payload: { type: 'question/requested', sessionId: 's1', questions: [] } }), [])
})

check('MuxFrameMapper maps the title projection', () => {
  const mapper = new MuxFrameMapper()
  const events = mapper.map({ rpcId: '', payload: { type: 'session/projection', sessionId: 's1', key: 'title', value: 'New title' } })
  assert.deepEqual(events, [{ type: 'session/updated', sessionId: 's1', title: 'New title' }])
})

check('toSessionModels maps the Host catalog into ModelGroup/ModelOption', () => {
  const models = toSessionModels({
    current: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' },
    routable: true,
    groups: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [
          {
            id: 'deepseek-chat',
            name: 'DeepSeek Chat',
            description: 'fast',
            reasoning: { efforts: [{ id: 'high', name: 'High' }, { id: 'off' }], defaultEffort: 'high' },
          },
          { id: 'deepseek-reasoner', name: 'Reasoner' },
          { name: 'malformed (no id)' },
        ],
      },
      { id: 'empty', models: [] },
      { name: 'malformed group (no id)' },
    ],
  })
  assert.deepEqual(models.current, { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' })
  assert.equal(models.routable, true)
  assert.deepEqual(models.groups.map(g => g.id), ['deepseek', 'empty'])
  assert.deepEqual(models.groups[0].models.map(m => m.id), ['deepseek-chat', 'deepseek-reasoner'])
  assert.equal(models.groups[0].models[0].description, 'fast')
  assert.deepEqual(models.groups[0].models[0].reasoning.efforts, [{ id: 'high', name: 'High' }, { id: 'off', name: 'off' }])
  assert.equal(models.groups[0].models[0].reasoning.defaultEffort, 'high')
  assert.equal(models.groups[0].models[1].reasoning, undefined)
  assert.equal(models.groups[1].name, 'empty')
})

await checkAsync('DSH projections override route validity without changing the model automatically', async () => {
  const connection = makeConnection()
  const current = {provider:'deepseek-official', model:'deepseek-flash'}
  const stale = {...current, provider:'deepseek'}
  let projection
  const groups = [{ id:current.provider, name:'API', models:[{id:current.model, name:'Flash'}] }]
  connection.alpha = {
    sessionModels: async () => ({current, groups, usesDefault:true, routable:true}),
    sessionSelectModel: assert.fail,
  }
  connection.sessionProjections = async () => ({modelSelection:projection})
  const initial = await connection.sessionModels('new-session')
  assert.deepEqual(initial.current, current)
  assert.equal(initial.usesDefault, true)
  assert.equal(initial.routable, true)
  projection = {next:stale}
  const retired = await connection.sessionModels('old-session')
  assert.deepEqual(retired.current, stale)
  assert.equal(retired.usesDefault, false)
  assert.equal(retired.routable, false)
  assert.deepEqual(retired.groups, groups)
  projection = {next:{...current, model:'missing'}}
  assert.equal((await connection.sessionModels('old-session')).routable, false)
  connection.alpha.sessionModels = async () => ({current:stale, groups, usesDefault:true, routable:false})
  projection = {next:current}
  assert.equal((await connection.sessionModels('old-session')).routable, true)
})

check('toSessionModels rejects a malformed current selection', () => {
  assert.throws(() => toSessionModels({ current: { provider: 'p' }, groups: [], routable: false }), /invalid model selection/i)
})

check('an outgoing prompt stays below inherited history, including an identical earlier question', () => {
  const previous = [{ id:'old', role:'user', text:'检查' }, { id:'answer', role:'assistant', text:'旧回复' }]
  const turn = outgoingTurn(previous, '检查')
  assert.equal(echoesPrompt(turn, previous[0]), false)
  assert.deepEqual(withOutgoingUser(previous, turn).map(message => message.id), ['old','answer',turn.user.id])
  const reply = { id:'new-answer', role:'assistant', text:'新回复' }
  const echo = { id:'server-user', role:'user', text:'检查' }
  assert.deepEqual(withOutgoingUser([...previous, reply, echo], turn).map(message => message.id),
    ['old','answer','server-user','new-answer'])
  assert.deepEqual(withOutgoingUser(previous, { ...turn, echo }).map(message => message.id), ['old','answer','server-user'])
  const live = [...previous, echo, reply]
  assert.equal(reconcileOutgoingSnapshot(live, previous, { ...turn, echo }), live)
  assert.equal(reconcileOutgoingSnapshot(live, [...previous, echo], { ...turn, echo }), live)
  const imageTurn = outgoingTurn(previous, '', [{ name: 'sample.png', mediaType: 'image/png', data: 'AA==' }])
  const imageEcho = { id: 'image-echo', role: 'user', text: '' }
  const imageMessages = withOutgoingUser([...previous, imageEcho], imageTurn)
  assert.equal(imageMessages.length, previous.length + 1)
  assert.equal(imageMessages.at(-1).id, 'image-echo')
  assert.equal(imageMessages.at(-1).attachments[0].uri, 'data:image/png;base64,AA==')
})

check('background sends shed inline images without changing pending sends, live messages or prompt placement', () => {
  const previous = [{ id: 'old', role: 'user', text: 'same' }, { id: 'old-reply', role: 'assistant', text: 'ok' }]
  const image = { name: 'sample.png', mediaType: 'image/png', data: 'A'.repeat(warmHistoryBytes / 2) }
  const pending = outgoingTurn(previous, 'same', [image])
  const active = { ...outgoingTurn(previous, 'new', [image]), acknowledged: true }
  const reference = { attachmentId: 'remote' }
  const echo = { ...pending.user, id: 'echo', attachments: [{ ...pending.user.attachments[0], reference }] }
  const sent = { ...pending, acknowledged: true, echo, started: true }
  const turns = new Map([['active', active], ['pending', pending], ['sent', sent]])
  trimOutgoing(turns, 'active')
  assert.equal(turns.get('pending'), pending)
  assert.equal(turns.get('active'), active)
  assert.ok(active.user.attachments[0].uri && pending.user.attachments[0].uri && echo.attachments[0].uri)
  const compact = turns.get('sent')
  assert.equal(compact.user.attachments[0].uri, undefined)
  assert.equal(compact.echo.attachments[0].uri, undefined)
  assert.equal(compact.echo.attachments[0].reference, reference)
  const reply = { id: 'new', role: 'assistant', text: 'ok', turnCompletedAt: 2 }
  assert.deepEqual(withOutgoingUser([...previous, reply], compact).map(item => item.id), ['old', 'old-reply', 'echo', 'new'])
  assert.equal(observeOutgoing(compact, [echo, reply]), undefined)
  // Completion and navigation can both precede the submit response.
  turns.set('pending', { ...pending, finished: true, acknowledged: true })
  trimOutgoing(turns, 'active')
  const finished = turns.get('pending')
  assert.equal(finished.user.attachments[0].uri, undefined)
  assert.equal(finished.user.attachments[0].name, image.name)
  assert.equal(observeOutgoing(finished, previous), finished)
  assert.equal(observeOutgoing(finished, [echo]), undefined)
})

check('the background send budget includes all sessions, echo payloads and history IDs, preserving interrupts', () => {
  const previous = [{ id: 'old', role: 'user', text: '' }, { id: 'answer', role: 'assistant', text: 'ok', turnCompletedAt: 1 }]
  const echo = { id: 'echo', role: 'user', text: 'x'.repeat(warmHistoryBytes / 3) }
  const first = { ...outgoingTurn(previous, ''), echo, acknowledged: true, started: true, stopping: true }
  const last = { ...outgoingTurn(previous, 'y'.repeat(warmHistoryBytes / 3)), acknowledged: true }
  const longHistory = Array.from({ length: 3000 }, (_, i) => ({ id: 'z'.repeat(200) + i })).concat(previous)
  const large = { ...outgoingTurn(longHistory, ''), acknowledged: true }
  const turns = new Map([['first', first], ['large', large], ['done', { ...large, finished: true }], ['last', last]])
  trimOutgoing(turns)
  assert.equal(turns.get('last'), last)
  assert.equal(turns.has('done'), false)
  const reply = { id: 'new', role: 'assistant', text: 'ok', turnCompletedAt: 2 }
  for (const key of ['first', 'large']) {
    const marker = turns.get(key)
    assert.ok(marker.statusOnly)
    assert.equal(marker.historyIds.size, 0)
    assert.equal(marker.echo, undefined)
    assert.equal(echoesPrompt(marker, previous[0]), false)
    assert.equal(withOutgoingUser(previous, marker), previous)
    assert.equal(reconcileOutgoingSnapshot([reply], previous, marker), previous)
    assert.equal(observeOutgoing(marker, previous), marker)
    assert.equal(observeOutgoing(marker, [...previous, echo]), marker)
    assert.equal(observeOutgoing(marker, [...previous, echo, reply]), undefined)
  }
  const stopping = turns.get('first')
  assert.equal(stopping.user.id, first.user.id)
  assert.ok(stopping.acknowledged && stopping.started && stopping.stopping && !stopping.finished)
  assert.equal(observeOutgoing(stopping, [...previous, { ...echo, id: 'other' }, reply]), stopping)
  assert.equal(observeOutgoing(turns.get('large'), [echo, reply]), turns.get('large'))
})

check('toModelSelection normalizes a Host-confirmed selection', () => {
  assert.deepEqual(toModelSelection({ provider: 'p', model: 'm', reasoningEffort: 'low' }), { provider: 'p', model: 'm', reasoningEffort: 'low' })
  assert.deepEqual(toModelSelection({ provider: 'p', model: 'm', reasoningEffort: '' }), { provider: 'p', model: 'm' })
  assert.throws(() => toModelSelection({ provider: '', model: 'm' }), /invalid model selection/i)
})

check('createdSessionInfo returns a blank, immediately usable SessionInfo', () => {
  const created = createdSessionInfo('sess-1', { workspaceId: 'ws-1', now: 1234 })
  assert.deepEqual(created, {
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    title: '新会话',
    updatedAt: 1234,
    running: false,
    blank: true,
  })
  const bare = createdSessionInfo('sess-2', { now: 1 })
  assert.equal(bare.workspaceId, undefined)
  assert.equal(bare.title, '新会话')
})

// --- subagent settle notices ------------------------------------------------

const NOTICE_TEXT = 'Background subagent 01ABC finished and will do no further work unless you send it more.'
const NOTICE_BODY = '## Result\n\nFixed **3** files.'
const noticePayload = {
  message: {
    content: [
      { type: 'text', text: NOTICE_TEXT },
      { type: 'text', text: 'Its closing message:' },
      { type: 'text', text: NOTICE_BODY },
    ],
    source: {
      kind: 'subagent-settled',
      form: 'notice',
      summary: NOTICE_TEXT,
      senderSessionId: 'child-session-1',
    },
  },
}

check('noticeFields splits a subagent-settled user/message into summary + markdown body', () => {
  assert.deepEqual(noticeFields(noticePayload), {
    noticeKind: 'subagent-settled',
    noticeSummary: NOTICE_TEXT,
    senderId: 'child-session-1',
    text: NOTICE_BODY,
  })
  // Flat payload shape (source/content not wrapped in `message`).
  assert.deepEqual(noticeFields({ content: noticePayload.message.content, source: noticePayload.message.source }), {
    noticeKind: 'subagent-settled',
    noticeSummary: NOTICE_TEXT,
    senderId: 'child-session-1',
    text: NOTICE_BODY,
  })
  // Any `subagent*` kind is a notice; missing separator and summary still work.
  const noSummary = noticeFields({
    message: {
      content: [{ type: 'text', text: '## Answer\n\nok' }],
      source: { kind: 'subagent-update', senderSessionId: 'child-2' },
    },
  })
  assert.deepEqual(noSummary, { noticeKind: 'subagent-update', senderId: 'child-2', text: '## Answer\n\nok' })
  // Empty body still yields a notice card with text ''.
  assert.deepEqual(noticeFields({ message: { content: [{ type: 'text', text: NOTICE_TEXT }], source: { kind: 'subagent-settled', summary: NOTICE_TEXT } } }), {
    noticeKind: 'subagent-settled',
    noticeSummary: NOTICE_TEXT,
    text: '',
  })
})

check('noticeFields ignores ordinary user messages and malformed sources', () => {
  assert.equal(noticeFields({ message: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }), undefined)
  assert.equal(noticeFields({ message: { content: [{ type: 'text', text: 'hi' }] } }), undefined)
  assert.equal(noticeFields({ message: { source: 'not-a-record' } }), undefined)
  assert.equal(noticeFields(null), undefined)
  assert.equal(noticeFields({ message: { source: { kind: 42 } } }), undefined)
  // Malformed content blocks do not throw.
  assert.deepEqual(noticeFields({ message: { content: [42, { type: 'text', text: 7 }, { type: 'text', text: 'body' }], source: { kind: 'subagent-settled' } } }), {
    noticeKind: 'subagent-settled',
    text: 'body',
  })
})

check('DSH hides generated context on live and history paths, retaining human text, attachments and quoted examples', () => {
  const runtime = '<system-reminder>\nThe following information describes your current session:\nplatform: test\n</system-reminder>'
  const skills = '<system-reminder>\nA skill is a reusable set of task-specific instructions. The following skills are available in this session:\n<available_skills></available_skills>\n</system-reminder>'
  const clock = 'Time sampled while preparing turn 1, step 1: 2026-01-05T14:22:00+08:00[Asia/Shanghai]\n' +
    'Browser time zone for this request: Asia/Shanghai. Interpret otherwise-unqualified dates and times in this zone.\n' +
    'Elapsed since the preceding model-visible message: unavailable.'
  const injected = runtime + skills + '\n' + clock
  const quote = 'Example:\n```xml\n' + injected + '\n```'
  const mapper = new MuxFrameMapper()
  const image = {type:'image', attachment:{ attachmentId:'pic', name:'test.png', mediaType:'image/png' }}
  for (const [data, expected] of [
    [{ content: injected }, undefined],
    [{ content: clock }, undefined],
    [{ content: '我的问题\n\n' + injected }, '我的问题'],
    [{ content: quote }, quote],
    [{ message: {content: injected, source: {kind:'user'}} }, injected],
    [{ content: 'runtime facts', source: {kind:'plugin', plugin:'@deepseek-ai/dsh-system-prompt'} }, undefined],
    [{ content: 'clock reading', source: {kind:'plugin', plugin:'time-context'} }, undefined],
    [{ message: {content:'catalog update', source:{kind:'skill-catalog'}} }, undefined],
    [{ content: 'fresh PTC environment', source: {kind:'ptc-mode'} }, undefined],
    [{ content: 'fresh PTC environment', source: {kind:'user'} }, 'fresh PTC environment'],
    [{ content: [{ type:'text', text:injected }, image] }, ''],
  ]) {
    const event = {type:'user/message', seq:12, time:101, data}
    const history = foldHistory([{event}], 'session')
    const live = mapper.map({ payload: {type:'session/event', sessionId:'session', event} })
    assert.equal(history.length, expected === undefined ? 0 : 1)
    assert.equal(history[0]?.text, expected)
    assert.deepEqual(live.map(e => e.message), history)
    if (expected === '') assert.equal(history[0].attachments[0].reference.attachmentId, 'pic')
  }
  const raw = {type:'user/message', seq:13, time:102, data:{content:injected}}
  assert.equal(foldAgentHistory([{event:raw}], 'claude:session')[0].text, injected)
  assert.equal(mapper.map({payload:{type:'session/event', sessionId:'codex:session', event:raw}})[0].message.text, injected)
})

await checkAsync('only preview recovery removes a cut-off generated reminder outside fenced code', async () => {
  const { stripDshSystemReminders } = await import(new URL('dsh-system-reminders.ts', lib))
  const clipped = '<system-reminder>\nA skill is a reusable set of task-specific instructions. more…'
  assert.equal(stripDshSystemReminders('保留正文\n' + clipped, true), '保留正文')
  for (const text of ['```\n' + clipped, '<system-reminder>这里是一段引用…']) {
    assert.equal(stripDshSystemReminders(text, true), text)
  }
  assert.equal(stripDshSystemReminders(clipped), clipped)
})

check('foldHistory emits a notice row and ignores agent/inbox/spliced duplicates', () => {
  const messages = foldHistory([
    { event: { type: 'assistant/chunk', seq: 1, time: 10, data: { chunk: { type: 'text-delta', text: 'working' } } } },
    { event: { type: 'user/message', seq: 2, time: 20, data: noticePayload } },
    { event: { type: 'agent/inbox/spliced', seq: 3, time: 30, data: noticePayload } },
    { event: { type: 'user/message', seq: 4, time: 40, data: { message: { content: [{ type: 'text', text: 'real user' }], source: { kind: 'user' } } } } },
  ], 's1')
  assert.deepEqual(messages.map(m => m.role), ['assistant', 'notice', 'user'])
  assert.deepEqual(messages[1], {
    id: 's1:n2',
    role: 'notice',
    text: NOTICE_BODY,
    noticeKind: 'subagent-settled',
    noticeSummary: NOTICE_TEXT,
    senderId: 'child-session-1',
    createdAt: 20,
  })
  // agent/inbox/spliced carries the same payload but must not duplicate it.
  assert.equal(messages[2].text, 'real user')
})

check('MuxFrameMapper maps a live subagent notice to message/added (no assistant events)', () => {
  const mapper = new MuxFrameMapper()
  const events = mapper.map({
    rpcId: '',
    payload: { type: 'session/event', sessionId: 's1', event: { type: 'user/message', seq: 7, time: 70, data: noticePayload } },
  })
  assert.deepEqual(events, [{
    type: 'message/added',
    sessionId: 's1',
    message: {
      id: 's1:n7',
      role: 'notice',
      text: NOTICE_BODY,
      noticeKind: 'subagent-settled',
      noticeSummary: NOTICE_TEXT,
      senderId: 'child-session-1',
      createdAt: 70,
    },
  }])
  // Ordinary user messages keep the normal mapping.
  const userEvents = mapper.map({
    rpcId: '',
    payload: {
      type: 'session/event',
      sessionId: 's1',
      event: { type: 'user/message', seq: 8, time: 80, data: { message: { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } } } },
    },
  })
  assert.equal(userEvents[0].message.role, 'user')
})

// Agent Teams relay messages: content = ['Team message from <name>:', '<markdown>'].
const AGENT_SUMMARY = 'Team message from transport-dev:'
const AGENT_BODY = '## Update\n\nDone with the transfer layer.'
const agentMessagePayload = {
  message: {
    content: [
      { type: 'text', text: AGENT_SUMMARY },
      { type: 'text', text: AGENT_BODY },
    ],
    source: { kind: 'agent-message', form: 'relay', senderSessionId: 'agent-session-1' },
  },
}

check('noticeFields splits an agent-message (Agent Teams relay) into summary + markdown body', () => {
  assert.deepEqual(noticeFields(agentMessagePayload), {
    noticeKind: 'agent-message',
    noticeSummary: AGENT_SUMMARY,
    senderId: 'agent-session-1',
    text: AGENT_BODY,
  })
  // Multiple body segments are joined with a blank line, markdown preserved.
  assert.deepEqual(noticeFields({
    message: {
      content: [{ type: 'text', text: AGENT_SUMMARY }, { type: 'text', text: 'line one' }, { type: 'text', text: '**line two**' }],
      source: { kind: 'agent-message', senderSessionId: 'agent-2' },
    },
  }), {
    noticeKind: 'agent-message',
    noticeSummary: AGENT_SUMMARY,
    senderId: 'agent-2',
    text: 'line one\n\n**line two**',
  })
  // Single segment: it becomes the summary and the body is empty.
  assert.deepEqual(noticeFields({
    message: { content: [{ type: 'text', text: AGENT_SUMMARY }], source: { kind: 'agent-message' } },
  }), { noticeKind: 'agent-message', noticeSummary: AGENT_SUMMARY, text: '' })
  // Malformed content/missing sender must not throw.
  assert.deepEqual(noticeFields({ message: { content: null, source: { kind: 'agent-message' } } }), {
    noticeKind: 'agent-message',
    text: '',
  })
  // Similar but unrelated kinds stay ordinary user messages.
  for (const kind of ['user', 'time-context', 'repeat-tool-reminder', 'agent-message-extra', 'agent']) {
    assert.equal(noticeFields({ message: { content: [{ type: 'text', text: 'hi' }], source: { kind } } }), undefined, kind)
  }
})

check('foldHistory and MuxFrameMapper emit agent-message rows as notices', () => {
  const messages = foldHistory([
    { event: { type: 'user/message', seq: 9, time: 90, data: agentMessagePayload } },
  ], 's1')
  assert.deepEqual(messages, [{
    id: 's1:n9',
    role: 'notice',
    text: AGENT_BODY,
    noticeKind: 'agent-message',
    noticeSummary: AGENT_SUMMARY,
    senderId: 'agent-session-1',
    createdAt: 90,
  }])
  const mapper = new MuxFrameMapper()
  const events = mapper.map({
    rpcId: '',
    payload: { type: 'session/event', sessionId: 's1', event: { type: 'user/message', seq: 10, time: 100, data: agentMessagePayload } },
  })
  assert.deepEqual(events, [{
    type: 'message/added',
    sessionId: 's1',
    message: {
      id: 's1:n10',
      role: 'notice',
      text: AGENT_BODY,
      noticeKind: 'agent-message',
      noticeSummary: AGENT_SUMMARY,
      senderId: 'agent-session-1',
      createdAt: 100,
    },
  }])
})

// --- slash commands (`commands/execute`) ------------------------------------

check('validateCommandInput rejects empty session/command locally', () => {
  assert.throws(() => validateCommandInput('', '/plan'), /session id is required/i)
  assert.throws(() => validateCommandInput('   ', '/plan'), /session id is required/i)
  assert.throws(() => validateCommandInput('s1', ''), /Cannot run an empty command/i)
  assert.throws(() => validateCommandInput('s1', '   '), /Cannot run an empty command/i)
  assert.throws(() => validateCommandInput(undefined, '/plan'), /session id is required/i)
  assert.deepEqual(validateCommandInput(' s1 ', ' /plan '), { sessionId: 's1', line: '/plan' })
})

check('normalizeCommandResult validates and forwards {kind,text}', () => {
  assert.deepEqual(normalizeCommandResult({ kind: 'success', text: 'done' }), { kind: 'success', text: 'done' })
  assert.deepEqual(normalizeCommandResult({ kind: 'error', text: 'bad command' }), { kind: 'error', text: 'bad command' })
  assert.deepEqual(normalizeCommandResult({ kind: 'success' }), { kind: 'success' })
  assert.deepEqual(normalizeCommandResult({ kind: 'success', text: '' }), { kind: 'success' })
  assert.deepEqual(normalizeCommandResult({ kind: 'success', text: 42 }), { kind: 'success' })
  assert.throws(() => normalizeCommandResult({ kind: 'weird' }), /invalid command result/i)
  assert.throws(() => normalizeCommandResult(null), /invalid command result/i)
})

await checkAsync('executeHostCommand validates, passes the trimmed line through and returns the result', async () => {
  const calls = []
  const result = await executeHostCommand(async (sessionId, line) => {
    calls.push([sessionId, line])
    return { kind: 'success', text: 'ok' }
  }, ' session-1 ', ' /plan step 2 ')
  assert.deepEqual(result, { kind: 'success', text: 'ok' })
  assert.deepEqual(calls, [['session-1', '/plan step 2']])
})

await checkAsync('executeHostCommand does not call the Host for an empty command', async () => {
  let calls = 0
  await assert.rejects(executeHostCommand(async () => { calls += 1 }, 's1', '   '), /empty command/i)
  assert.equal(calls, 0)
})

await checkAsync('RemoteConnection.executeCommand forwards and maps a slash command', async () => {
  const connection = makeConnection()
  const calls = []
  connection.alpha = {
    sessionExecuteCommand: async (sessionId, line) => {
      calls.push([sessionId, line])
      return { kind: 'error', text: 'Unknown command: /nope' }
    },
  }
  const result = await connection.executeCommand('s1', ' /nope ')
  assert.deepEqual(result, { kind: 'error', text: 'Unknown command: /nope' })
  assert.deepEqual(calls, [['s1', '/nope']])
})

await checkAsync('RemoteConnection.executeCommand rejects an empty command without an RPC', async () => {
  const connection = makeConnection()
  let calls = 0
  connection.alpha = { sessionExecuteCommand: async () => { calls += 1; return { kind: 'success' } } }
  await assert.rejects(connection.executeCommand('s1', '  '), /empty command/i)
  await assert.rejects(connection.executeCommand(' ', '/plan'), /session id is required/i)
  assert.equal(calls, 0)
})

await checkAsync('RemoteConnection.executeCommand maps an unsupported Host to a readable error', async () => {
  const connection = makeConnection()
  connection.alpha = {
    sessionExecuteCommand: async () => { throw new RemoteGatewayError('UNSUPPORTED', '') },
  }
  await assert.rejects(connection.executeCommand('s1', '/compact'), /does not support this operation/i)
})

await checkAsync('RemoteConnection.executeCommand rejects an invalid Host result', async () => {
  const connection = makeConnection()
  connection.alpha = { sessionExecuteCommand: async () => ({ kind: 'nope' }) }
  await assert.rejects(connection.executeCommand('s1', '/goal ship it'), /invalid command result/i)
})

function makeConnection(serverUrl = 'http://localhost:8080') {
  // A never-connected RemoteConnection: the command tests inject a fake
  // `alpha` client so no transport/RPC is involved.
  return new RemoteConnection({
    serverUrl,
    identity: { deviceId: 'client-1', name: 'smoke', platform: 'web', publicKey: 'p'.repeat(43), privateKey: 'k'.repeat(43) },
    host: { deviceId: 'host-1', name: 'host', platform: 'web', identityKey: 'i'.repeat(43), membershipId: 'member-1', online: true },
    accessToken: 'test-token',
    onEvent: () => {},
    onState: () => {},
  })
}

await checkAsync('DSH readers leave an idle writer alone; a refused send retries only the original input', async () => {
  const client = makeConnection()
  const calls = []
  let reads = 0
  const held = new RemoteGatewayError('session/writer-held', 'native owner')
  const image = { name:'draft.png', mediaType:'image/png', data:'YQ==' }
  client.alpha = {
    async sessionHistory() { reads++; return { events:[], hasMore:false } },
    async sessionPrompt(...args) {
      calls.push(args)
      if (calls.length === 1) throw held
    },
  }
  await client.openSession('s1')
  await client.openSession('s1')
  assert.equal(reads, 1)
  assert.deepEqual(calls, [])
  let waits = 0
  const first = client.prompt('s1', 'draft', [image], { onWriterWait:() => waits++ })
  await assert.rejects(client.prompt('s1', 'draft', [image]), /正在提交/)
  await first
  assert.equal(waits, 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls[0][0], 's1')
  assert.equal(calls[0][1], 'draft')
  assert.ok(calls[0][2])
  assert.deepEqual(calls[0][3], [image])
  await client.prompt('s1', 'draft', [image])
  assert.notEqual(calls[2][2], calls[1][2])
})

await checkAsync('DSH wait stops on caller abort, navigation, disconnect, or timeout; an accepted in-flight send stays accepted', async () => {
  for (const operation of ['abort', 'switch', 'close', 'disconnect', 'timeout']) {
    const client = makeConnection()
    const control = new AbortController()
    let attempts = 0
    const waiting = Promise.withResolvers()
    client.currentSessionId = 's1'
    client.alpha = {
      async sessionPrompt() { attempts++; throw new RemoteGatewayError('session/writer-held', 'refused') },
      async sessionHistory() { return { events:[], hasMore:false } },
      async close() {},
    }
    const realNow = Date.now
    try {
      const send = client.prompt('s1','keep me', [], { signal:control.signal, onWriterWait:() => {
        if (operation === 'timeout') Date.now = () => realNow() + 60000
        waiting.resolve()
      } })
      const observed = assert.rejects(send, error => operation === 'timeout' ? error.code === 'session/writer-held' :
        toReadableError(error).name === 'AbortError')
      await waiting.promise
      if (operation === 'abort') control.abort()
      if (operation === 'switch') await client.openSession('s2')
      if (operation === 'close') await client.closeSession()
      if (operation === 'disconnect') await client.close()
      await observed
      assert.equal(attempts, 1)
    } finally { Date.now = realNow }
  }
  const client = makeConnection()
  const control = new AbortController()
  client.alpha = { async sessionPrompt() { control.abort() } }
  await client.prompt('s1','already accepted', [], { signal:control.signal })
})

await checkAsync('DSH does not automatically replay an uncertain submission or other busy errors', async () => {
  const client = makeConnection()
  const ids = []
  let failure = new RemoteGatewayError('RPC_TIMEOUT', 'ack lost')
  client.alpha = { async sessionPrompt(_session, _text, id) { ids.push(id); if (failure) throw failure } }
  const options = { onWriterWait() { throw Error('unexpected replay') } }
  await assert.rejects(client.prompt('s1', 'same draft', [], options), error => error === failure)
  failure = undefined
  await client.prompt('s1', 'same draft', [], options)
  assert.equal(ids[1], ids[0])
  failure = new RemoteGatewayError('session/agent-busy', 'not an ownership refusal')
  await assert.rejects(client.prompt('s1', 'another draft', [], options), error => error === failure)
  assert.equal(ids.length, 3)
})

// --- session usage (footer statistics) --------------------------------------

await checkAsync('Claude mobile requires an advertised writer and routes creation to the selected ACP workspace', async () => {
  const client = makeConnection()
  let created = 0
  client.acpClient = () => ({
    async call(method, params) { assert.equal(method, 'xw/releaseClaudeInput'); assert.deepEqual(params, { sessionId: 'native-1' }) },
    async createSession(cwd, mode, backend) {
      assert.deepEqual([cwd, mode, backend], ['/work', undefined, 'claude'])
      created++
      return { sessionId: 'native-1', cwd }
    },
  })
  client.core = {}
  client.state = 'connected'
  client.features = { capabilities: ['agent.acp.claude.v1'] }
  await assert.rejects(client.createSession({ backend: 'claude', cwd: '/work' }), /Host/)
  client.features.capabilities.push('xw.claude.input.v1')
  await assert.rejects(client.createSession({ backend: 'claude' }), /工作目录/)
  const session = await client.createSession({ backend: 'claude', cwd: '/work' })
  assert.equal(created, 1)
  assert.deepEqual([session.sessionId, session.backend, session.cwd], ['claude:native-1', 'claude', '/work'])
  assert.deepEqual(await client.history(session.sessionId), [])
  assert.equal((await client.sessionModels('claude:another-device')).routable, false)
})

await checkAsync('Claude reconnects after stream loss, ignores old frames and rejects unaccepted prompts', async () => {
  const { ClaudeSession } = await import(new URL('claude-session.ts', lib))
  const events = [], streams = []
  let releases = 0, accepted = true
  const session = new ClaudeSession('claude:c', 'c', {
    async call() { releases++ },
    async openStream(id, frame, closed, signal) {
      streams.push({ frame, closed, signal })
      return { async close() {} }
    },
    async selectPermission() {},
    async prompt() { return { accepted } },
  }, event => events.push(event))
  await session.prompt('first')
  streams[0].closed()
  assert.equal(session.running, false)
  await session.prompt('second')
  assert.equal(releases, 1)
  assert.equal(streams.length, 2)
  assert.ok(streams[0].signal.aborted && !streams[1].signal.aborted)
  const complete = { frame:{method:'session/update', params:{sessionId:'c', update:{sessionUpdate:'prompt_completed'}}} }
  streams[0].frame(complete)
  streams[0].closed()
  assert.equal(session.running, true)
  streams[1].frame(complete)
  assert.equal(session.running, false)
  accepted = false
  await assert.rejects(session.prompt('not dispatched'), /未接收/)
  assert.equal(session.running, false)
  await session.close()
  await assert.rejects(session.prompt('disposed'), { name: 'AbortError' })
  assert.equal(streams.length, 3)
})

await checkAsync('Claude streams text, resolves only the current explicit approval, and ends failed or cancelled turns', async () => {
  const { ClaudeSession } = await import(new URL('claude-session.ts', lib))
  const events = [], actions = []
  let frame
  const acp = {
    async call(method, params) { assert.equal(method, 'xw/releaseClaudeInput'); assert.equal(params.sessionId, 'x') },
    async openStream(id, listener) { frame = listener; actions.push('stream'); return { close: async () => {} } },
    async selectPermission(id, backend, preset) { actions.push(preset) },
    async prompt() { actions.push('prompt'); return { accepted: true } },
    async respond(handle, decision) { actions.push([handle, decision]); return { resolved: true } },
    async cancel(id) { actions.push(['cancel', id]) },
  }
  const session = new ClaudeSession('claude:x', 'x', acp, event => events.push(event))
  const permission = (handle, id = 'x', options = ['allow_once', 'reject_once']) => frame({ frame: { method: 'session/request_permission',
    params: { sessionId: id, requestHandle: handle, toolCall: { title: 'Write file', rawInput: { path: 'hello.txt' } },
      options: options.map(kind => ({ kind, optionId: kind + '-id' })) } } })
  const update = data => frame({ frame: { method: 'session/update', params: { sessionId: 'x', update: data } } })
  await session.prompt('hello')
  assert.deepEqual(actions, ['stream', 'workspace-write', 'prompt'])
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello!' } })
  assert.equal(events.at(-1).text, 'hello!')
  permission('other', 'other-session'); await assert.rejects(session.respond('other', true))
  permission('no-grants', 'x', ['allow_always', 'reject_once'])
  await assert.rejects(session.respond('no-grants', true))
  await session.respond('no-grants', false); assert.deepEqual(actions.at(-1), ['no-grants', 'reject-once'])
  permission('one'); assert.match(events.at(-1).message.text, /hello.txt/)
  await session.respond('one', true); await assert.rejects(session.respond('one', true))
  assert.deepEqual(actions.at(-1), ['one', 'allow-once'])
  session.setForeground(false); permission('hidden'); assert.deepEqual(actions.at(-1), ['hidden', 'cancel'])
  session.setForeground(true); permission('expiring')
  update({ sessionUpdate: 'prompt_failed', code: 'CLAUDE_UPSTREAM_TIMEOUT' })
  assert.ok(events.some(event => event.message?.noticeKind === 'claude-error' && event.message.text.includes('超时')))
  assert.equal(events.at(-1).running, false)
  await assert.rejects(session.respond('expiring', true))
  await session.prompt('again')
  await session.cancel(); assert.deepEqual(actions.at(-1), ['cancel', 'x'])
  update({ sessionUpdate: 'prompt_completed', stopReason: 'cancelled' }); assert.equal(session.running, false)
  permission('closed'); await session.close()
  assert.deepEqual(actions.at(-1), ['closed', 'cancel'])
})

await checkAsync('Host extensions come from the connected Host description and never require a trial send', async () => {
  const { probeRemoteHostFeatures } = await import(new URL('../vendor/client-core/remote-gateway.ts', lib))
  const connection = makeConnection()
  const queried = []
  let flags = ['codex.appserver.v1']
  connection.core = { async rpc(method, params) {
    queried.push(method)
    assert.deepEqual(params, {})
    assert.equal(method, 'harness.transport.describe')
    return { capabilities: flags }
  } }
  assert.equal(connection.hostRuntimeCapabilities(), undefined)
  connection.features = await probeRemoteHostFeatures(connection.core, '0.1.0-rc.1')
  connection.state = 'connected'
  assert.deepEqual(connection.hostRuntimeCapabilities(), {
    hostDeviceId: 'host-1', codexSubmit: 'unknown', codexNativeQueue: 'unknown', codexQueueManagement: 'unknown', codexServiceTier: 'unknown', codexQuota: 'unknown', dshQuota: 'unknown',
    claudeInput: 'unknown', claudeDesktop: 'unknown', claudeDesktopText: 'unknown',
  })
  // DSH is connected but this Host lacks its quota extension.
  flags = ['harness.remote.v3', 'codex.appserver.v1', 'xw.host-capabilities.v1', 'xw.codex.submit-input.v1', 'xw.codex.account-quota.v1']
  connection.features = await probeRemoteHostFeatures(connection.core, '0.1.0-rc.1')
  assert.deepEqual(connection.hostRuntimeCapabilities(), {
    hostDeviceId: 'host-1', codexSubmit: 'supported', codexNativeQueue: 'unsupported', codexQueueManagement: 'unsupported', codexServiceTier: 'unsupported', codexQuota: 'supported', dshQuota: 'unsupported',
    claudeInput: 'unsupported', claudeDesktop: 'unsupported', claudeDesktopText: 'unsupported',
  })
  assert.deepEqual(await connection.accountQuota('harness-session'), { status: 'unavailable', reason: 'unsupported-host' })
  assert.deepEqual(queried, ['harness.transport.describe', 'harness.transport.describe'])
  connection.core = undefined
  assert.equal(connection.hostRuntimeCapabilities(), undefined)
})

await checkAsync('Quota distinguishes an inactive agent from a missing method without probing disabled agents', async () => {
  const connection = makeConnection()
  connection.state = 'connected'
  const reads = []
  connection.core = { async rpc(method) {
    reads.push(method)
    return { rateLimits: { primary: { usedPercent: 25 } } }
  } }
  const declared = 'xw.host-capabilities.v1'
  const quota = 'xw.codex.account-quota.v1'
  const app = 'codex.appserver.v1'
  const read = () => connection.backendAccountQuota('codex', { force: true })
  connection.features = { remoteGateway: true, capabilities: [declared, 'harness.remote.v3', 'xw.dsh.account-quota.v1'] }
  assert.deepEqual(await read(), { status: 'unavailable', reason: 'backend-disabled' })
  connection.features = { remoteGateway: false, capabilities: [declared, app] }
  assert.deepEqual(await connection.backendAccountQuota('harness'), { status: 'unavailable', reason: 'backend-disabled' })
  assert.deepEqual(await read(), { status: 'unavailable', reason: 'unsupported-host' })
  connection.features = { capabilities: [declared, app, quota], workspaceTypes: [{ id: 'codex', capability: app, available: false }] }
  assert.deepEqual(await connection.backendAccountQuota('codex'), { status: 'unavailable', reason: 'backend-unavailable' })
  connection.features = { capabilities: [declared, quota] }
  assert.deepEqual(await connection.backendAccountQuota('codex'), { status: 'unavailable', reason: 'backend-unavailable' })
  assert.deepEqual(reads, [])
  connection.features = { capabilities: [app] }
  assert.equal((await read()).windows[0].remainingPercent, 75)
  connection.features = { capabilities: [declared, app, quota] }
  assert.equal((await read()).windows[0].remainingPercent, 75)
  assert.deepEqual(reads, ['codex.app.call', 'codex.app.call'])
})

await checkAsync('Refreshing quota discovers a late Codex on the same connection without changing other agents', async () => {
  const connection = makeConnection()
  const base = ['xw.host-capabilities.v1', 'harness.remote.v3', 'xw.codex.account-quota.v1']
  const app = 'codex.appserver.v1'
  const ready = { capabilities: [...base, app, 'xw.claude.input.v1'], workspaceTypes: [{ id:'codex', name:'Codex', capability:app, available:true }] }
  connection.features = { remoteGateway:true, capabilities:base, workspaceTypes:[] }
  connection.state = 'connected'
  const events = [], reads = []
  connection.options.onEvent = event => events.push(event.type)
  const refresh = () => connection.backendAccountQuota('codex', { force:true })
  let description = { capabilities:base }
  connection.core = { async rpc(method) {
    reads.push(method)
    if (method === 'harness.transport.describe') return description
    assert.equal(method, 'codex.app.call')
    return { rateLimits: { primary: { usedPercent:25 } } }
  } }
  assert.equal((await refresh()).reason, 'backend-unavailable')
  assert.deepEqual(reads, ['harness.transport.describe'])
  description = ready
  const results = await Promise.all([refresh(), refresh()])
  assert.deepEqual(results.map(r => r.windows[0].remainingPercent), [75, 75])
  assert.deepEqual(reads, ['harness.transport.describe', 'harness.transport.describe', 'codex.app.call'])
  assert.equal((await connection.agentBackends()).find(agent => agent.backend === 'codex').available, true)
  assert.equal(connection.hostRuntimeCapabilities().claudeInput, 'unsupported')
  assert.equal(events.filter(type => type === 'codex/ready').length, 1)

  const old = makeConnection()
  old.state = 'connected'
  old.features = { capabilities:base }
  const { promise, resolve } = Promise.withResolvers()
  old.core = { rpc: () => promise, async close() {} }
  const late = old.backendAccountQuota('codex', { force:true })
  await old.close()
  resolve(ready)
  await assert.rejects(late)
  assert.equal((await old.agentBackends()).find(agent => agent.backend === 'codex').available, false)
})

await checkAsync('Codex discovery waits for visibility and stops when ready, disabled or disconnected', async () => {
  const previousDocument = globalThis.document, previousWindow = globalThis.window
  const timeout = globalThis.setTimeout, clear = globalThis.clearTimeout
  const connection = makeConnection()
  const base = ['xw.host-capabilities.v1', 'xw.codex.account-quota.v1']
  const timers = new Set()
  let probes = 0
  globalThis.window = {}
  globalThis.document = { hidden: true }
  globalThis.setTimeout = callback => { timers.add(callback); return callback }
  globalThis.clearTimeout = callback => timers.delete(callback)
  const tick = async () => {
    assert.equal(timers.size, 1)
    const [callback] = timers
    timers.delete(callback)
    await callback()
  }
  try {
    connection.core = { async rpc(method) {
      assert.equal(method, 'harness.transport.describe')
      probes++
      if (probes === 1) throw new Error('temporary failure')
      return { capabilities: [...base, 'codex.appserver.v1'] }
    }, async close() {} }
    for (const capabilities of [['codex.appserver.v1'], ['xw.host-capabilities.v1'], ['xw.codex.account-quota.v1']]) {
      connection.features = { capabilities }
      connection.setState('connected')
      assert.equal(timers.size, 0)
    }
    connection.features = { capabilities: base }
    connection.setState('connected')
    await tick()
    assert.equal(probes, 0)
    globalThis.document.hidden = false
    await tick()
    await tick()
    assert.equal(probes, 2)
    assert.equal((await connection.agentBackends()).find(agent => agent.backend === 'codex').available, true)
    assert.equal(timers.size, 0)
    connection.features = { capabilities: base }
    connection.setState('connected')
    assert.equal(timers.size, 1)
    await connection.close()
    assert.equal(timers.size, 0)
  } finally {
    globalThis.setTimeout = timeout
    globalThis.clearTimeout = clear
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

await checkAsync('Codex account quota reads the current account once and respects distinct limit windows and reset times', async () => {
  const connection = makeConnection()
  const limits = { primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: 1800000000 },
    secondary: { usedPercent: 100 }, credits: { hasCredits: true, unlimited: false, balance: '0.00' } }
  let response = { rateLimits: limits }
  connection.core = { async rpc(method, args) {
    assert.equal(method, 'codex.app.call')
    assert.deepEqual(args, { method: 'account/rateLimits/read', params: {} })
    return response
  } }
  assert.deepEqual(await connection.accountQuota('codex:s1'), { status: 'available', windows: [
    { label: '主要额度', limitId: 'codex', remainingPercent: 100, windowMinutes: 300, resetsAt: 1800000000000 },
    { label: '次要额度', limitId: 'codex', remainingPercent: 0 },
  ], balances: [{ label: '账户点数', value: '0.00' }] })
  response = { rateLimits: limits, rateLimitsByLimitId: { fast: { limitName: 'Fast', primary: { usedPercent: 75 } } } }
  assert.deepEqual(await connection.accountQuota('codex:s2', { force: true }), { status: 'available',
    windows: [{ label: 'Codex · 主要额度', limitId: 'codex', remainingPercent: 100, windowMinutes: 300, resetsAt: 1800000000000 },
      { label: 'Codex · 次要额度', limitId: 'codex', remainingPercent: 0 }, { label: 'Fast · 主要额度', limitId: 'fast', remainingPercent: 25 }],
    balances: [{ label: 'Codex · 账户点数', value: '0.00' }] })
  response = { rateLimits: { ...limits, planType: 'prolite' }, rateLimitsByLimitId: {
    codex: { limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 10080 }, secondary: null, credits: null, planType: null },
  }, rateLimitResetCredits: { availableCount: 0 } }
  assert.deepEqual(await connection.accountQuota('codex:s2', { force: true }), { status: 'available', plan: 'Pro',
    windows: [{ label: '主要额度', limitId: 'codex', remainingPercent: 60, windowMinutes: 10080 }, { label: '次要额度', limitId: 'codex', remainingPercent: 0 }],
    balances: [{ label: '账户点数', value: '0.00' }, { label: '可用额度重置次数', value: '0', unit: '次' }] })
  response = { rateLimits: { primary: { usedPercent: null }, credits: {} } }
  assert.deepEqual(await connection.accountQuota('codex:s1', { force: true }), { status: 'unavailable', reason: 'not-reported' })
})

check('Codex rail shows the weekly plan window or primary allowance, ignoring model limits and wallets', () => {
  const bucketPlan = id => ({ planType: id })
  assert.equal(codexAccountQuota({ rateLimitsByLimitId: { fast: bucketPlan('plus'), codex: bucketPlan('pro') } }).plan, 'Pro (More)')
  assert.equal(codexAccountQuota({ rateLimits: bucketPlan('prolite'), rateLimitsByLimitId: { codex: bucketPlan('promax') } }).plan, 'Pro')
  assert.equal(codexAccountQuota({ rateLimits: bucketPlan('promax') }).plan, 'Pro (Max)')
  assert.equal(codexAccountQuota({ rateLimitsByLimitId: { fast: bucketPlan('plus') } }).plan, undefined)
  const model = { limitName: 'Codex', primary: { usedPercent: 50, windowDurationMins: 10080 } }
  const plan = { limitName: 'Subscription', primary: { usedPercent: 0, windowDurationMins: 300 } }
  const read = codex => codexPlanWindow(codexAccountQuota({ rateLimitsByLimitId: { fast: model, codex } }))
  assert.equal(read({ ...plan, secondary: { usedPercent: 100, windowDurationMins: 10080 } }).remainingPercent, 0)
  assert.equal(read(plan).remainingPercent, 100)
  assert.equal(read(undefined), undefined)
  const legacy = { status: 'available', balances: [], windows: [
    { label: 'Fast · 主要额度', windowMinutes: 10080, remainingPercent: 40 },
    { label: 'Codex · 主要额度', windowMinutes: 300, remainingPercent: 80 },
  ] }
  assert.equal(codexPlanWindow(legacy), legacy.windows[1])
  assert.equal(codexPlanWindow({ ...legacy, windows: [{ label: '主要额度', remainingPercent: 70 }] }).remainingPercent, 70)
  assert.equal(codexPlanWindow({ ...legacy, windows: [], balances: [{ label: '可用总余额', value: '10' }] }), undefined)
  assert.equal(codexPlanWindow({ status: 'unavailable', reason: 'authentication' }), undefined)
})

await checkAsync('DSH account quota preserves wallet currency and precision and distinguishes a signed-out host', async () => {
  const connection = makeConnection()
  let wallet = { status: 'ready', value: [{ currency: 'CNY', balance: '1.002' }], bonusWallets: [{ currency: 'USD', balance: '0.00' }] }
  connection.core = { async rpc(method, request) {
    assert.equal(method, 'harness.remote.call')
    assert.equal(request.endpoint, 'account/getBalance')
    assert.deepEqual(Object.keys(request.payload.args), ['client'])
    assert.ok(request.payload.args.client.version)
    return { ok: true, value: wallet }
  } }
  assert.deepEqual(await connection.accountQuota('dsh-session'), { status: 'available', windows: [], walletSource: 'dsh-platform', balances: [
    { label: '普通余额', value: '1.002', unit: 'CNY' }, { label: '赠送余额', value: '0.00', unit: 'USD' },
  ] })
  let reason = 'Too many requests'
  connection.alpha = { async sessionPrompt() { throw new Error(reason) } }
  await assert.rejects(connection.prompt('dsh-session', 'test'), /Too many requests/)
  assert.ok(connection.cachedAccountQuota('harness'), 'a temporary rate limit is unrelated to the account balance')
  reason = 'Insufficient Balance'
  await assert.rejects(connection.prompt('dsh-session', 'test'), /Insufficient Balance/)
  assert.equal(connection.cachedAccountQuota('harness'), undefined)
  wallet = null
  assert.deepEqual(await connection.accountQuota('dsh-session'), { status: 'unavailable', reason: 'authentication' })
  wallet = { status: 'ready', source: 'deepseek-api', totalWallets: [{currency: 'CNY', balance: '9.25'}],
    value: [{currency: 'CNY', balance: '9.25'}], bonusWallets: [{currency: 'CNY', balance: '0'}] }
  assert.deepEqual(await connection.backendAccountQuota('harness'), { status: 'available', windows: [], walletSource: 'deepseek-api', balances: [
    { label: '可用总余额', value: '9.25', unit: 'CNY' }, { label: '充值余额', value: '9.25', unit: 'CNY' },
    { label: '赠送余额', value: '0', unit: 'CNY' },
  ] })
  const observed = []
  connection.options.onEvent = event => observed.push(event)
  const failure = { rpcId: '', payload: { type: 'session/event', sessionId: 'dsh-session',
    event: { type: 'turn/end', seq: 1, time: 1, data: { reason: { kind: 'error', error: { code: 'insufficient_balance' } } } } } }
  connection.handleFrame(failure)
  assert.equal(connection.cachedAccountQuota('harness'), undefined)
  const readWallet = connection.core.rpc
  const gate = Promise.withResolvers()
  connection.core.rpc = async (...args) => { await gate.promise; return readWallet(...args) }
  const refreshing = connection.backendAccountQuota('harness')
  connection.handleFrame(failure)
  gate.resolve()
  await refreshing
  connection.core.rpc = readWallet
  assert.ok(connection.cachedAccountQuota('harness'), 'replaying the same failed turn must preserve the refreshed wallet')
  assert.deepEqual(observed.filter(event => event.type === 'quota-invalidated').map(event => event.backend), ['harness'])
  for (const type of ['session/updated', 'assistant/done']) assert.equal(observed.filter(event => event.type === type).length, 2)
  for (const reason of ['custom-provider', 'key-rejected']) {
    wallet = {status: reason}
    assert.deepEqual(await connection.backendAccountQuota('harness', { force: true }), {status: 'unavailable', reason})
    assert.deepEqual(observed.at(-1), {type: 'quota-updated', backend: 'harness', value: {status: 'unavailable', reason}})
  }
  wallet = { status: 'failed' }
  await assert.rejects(connection.accountQuota('dsh-session'), /暂时无法读取/)
})

await checkAsync('Account quota distinguishes old hosts, unsupported providers, sign-in and transient failures', async () => {
  const connection = makeConnection()
  assert.deepEqual(await connection.accountQuota('claude:s1'), { status: 'unavailable', reason: 'unsupported' })
  for (const [code, reason] of [['METHOD_NOT_ALLOWED', 'unsupported-host'], ['FEATURE_NOT_SUPPORTED', 'unsupported'],
    ['CODEX_AUTH_REQUIRED', 'authentication'], ['CODEX_UNAVAILABLE', 'backend-unavailable']]) {
    connection.core = { rpc: async () => { throw Object.assign(new Error('private provider detail'), { code }) } }
    assert.deepEqual(await connection.accountQuota('codex:s1'), { status: 'unavailable', reason })
  }
  connection.core = { rpc: async () => { throw new Error('test transport interruption') } }
  await assert.rejects(connection.accountQuota('codex:s1'), /transport interruption/)
})

await checkAsync('Codex quota expires and coalesces invalidations during a visible refresh', async () => {
  const connection = makeConnection()
  const reads = []
  connection.core = {rpc: () => {
    const request = Promise.withResolvers()
    reads.push(request)
    return request.promise
  }}
  const resolveRead = percent => reads.at(-1).resolve({rateLimits: {primary: {usedPercent: percent}}})
  const now = Date.now
  let time = now()
  Date.now = () => time
  try {
    const first = connection.backendAccountQuota('codex')
    resolveRead(10)
    await first
    time += CODEX_QUOTA_REFRESH_MS - 1
    assert.equal((await connection.backendAccountQuota('codex')).windows[0].remainingPercent, 90)
    assert.equal(reads.length, 1)
    time++
    const expired = connection.backendAccountQuota('codex')
    connection.invalidateAccountQuota('codex')
    const rail = connection.backendAccountQuota('codex')
    connection.invalidateAccountQuota('codex')
    const details = connection.backendAccountQuota('codex')
    assert.equal(reads.length, 2)
    resolveRead(20)
    await expired
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reads.length, 3)
    resolveRead(30)
    assert.equal((await rail).windows[0].remainingPercent, 70)
    assert.equal((await details).windows[0].remainingPercent, 70)
    assert.equal(connection.cachedAccountQuota('codex').windows[0].remainingPercent, 70)
  } finally { Date.now = now }
})

await checkAsync('Queued quota refreshes cannot retry or publish on a replacement connection', async () => {
  const connection = makeConnection()
  const original = Promise.withResolvers()
  const updates = []
  connection.options.onEvent = event => {
    if (event.type === 'quota-updated') updates.push(event.value)
  }
  connection.core = { rpc: () => original.promise }
  const first = connection.backendAccountQuota('codex')
  connection.invalidateAccountQuota('codex')
  const waiting = assert.rejects(connection.accountQuota('codex:first'), /主机连接已切换/)
  connection.handleCoreClose(connection.core)
  let reads = 0
  connection.core = { async rpc() {
    reads++
    return { rateLimits: { primary: { usedPercent: 25 } } }
  } }
  original.resolve({ rateLimits: { primary: { usedPercent: 80 } } })
  await Promise.all([first, waiting])
  assert.equal(reads, 0)
  assert.deepEqual(updates, [])
  assert.equal(connection.cachedAccountQuota('codex'), undefined)
  const fresh = await connection.backendAccountQuota('codex')
  assert.equal(fresh.windows[0].remainingPercent, 75)
  assert.equal(reads, 1)
  assert.deepEqual(updates, [fresh])
})

await checkAsync('Host details and sessions share quota reads per backend and connection', async () => {
  const reads = []
  function quotaRpc(server, usedPercent) {
    return { async rpc(method) {
      reads.push([server, method])
      if (method === 'codex.app.call') return { rateLimits: { primary: { usedPercent } } }
      assert.equal(method, 'harness.remote.call')
      return { ok: true, value: { status: 'ready', value: [{ currency: 'CNY', balance: '2.00' }] } }
    } }
  }
  // Both endpoints advertise the same host identifier.
  const office = makeConnection('https://office.example.test')
  const studio = makeConnection('https://studio.example.test')
  const updates = []
  office.options.onEvent = event => {
    if (event.type === 'quota-updated') updates.push(event.backend)
  }
  office.core = quotaRpc('office', 10)
  studio.core = quotaRpc('studio', 80)
  const [fromHost, fromSession] = await Promise.all([
    office.backendAccountQuota('codex'), office.accountQuota('codex:first'),
  ])
  assert.equal(fromHost.windows[0].remainingPercent, 90)
  assert.deepEqual(fromSession, fromHost)
  assert.equal((await office.accountQuota('s-dsh')).balances[0].value, '2.00')
  assert.deepEqual(await office.accountQuota('codex:second'), fromHost)
  assert.equal((await office.backendAccountQuota('harness')).balances[0].value, '2.00')
  assert.equal((await studio.backendAccountQuota('codex')).windows[0].remainingPercent, 20)
  assert.deepEqual(reads, [['office', 'codex.app.call'], ['office', 'harness.remote.call'], ['studio', 'codex.app.call']])
  assert.deepEqual(updates, ['codex', 'harness'])

  // Drop a pending refresh with the transport. It must not replace the new connection's value.
  const late = Promise.withResolvers()
  office.core.rpc = () => late.promise
  const pending = office.accountQuota('codex:first', { force: true })
  await new Promise(resolve => setImmediate(resolve))
  office.handleCoreClose(office.core)
  office.core = quotaRpc('reconnected', 60)
  assert.equal((await office.accountQuota('codex:first')).windows[0].remainingPercent, 40)
  late.resolve({ rateLimits: { primary: { usedPercent: 95 } } })
  await Promise.allSettled([pending])
  assert.equal((await office.backendAccountQuota('codex')).windows[0].remainingPercent, 40)
  assert.deepEqual(reads.at(-1), ['reconnected', 'codex.app.call'])
  assert.equal(reads.length, 4)
  assert.deepEqual(updates, ['codex', 'harness', 'codex'], 'late responses cannot publish a snapshot to a new connection')
})

check('Codex footer separates all-time tokens, cache hits and last request context', () => {
  const usage = codexSessionUsage({
    total: { inputTokens: 100, cachedInputTokens: 75, cacheWriteInputTokens: 5, outputTokens: 20, totalTokens: 120 },
    last: { totalTokens: 16 }, modelContextWindow: 128,
  })
  assert.deepEqual(usage, { totalTokens: 120, contextTokens: 16, contextWindow: 128, cacheHitPercent: 75,
    tokenUsage: { uncachedInputTokens: 20, cacheReadTokens: 75, cacheWriteTokens: 5, outputTokens: 20 } })
  assert.deepEqual(codexSessionUsage({ total: { totalTokens: 0 } }), { totalTokens: 0 })
  assert.equal(codexSessionUsage({}), undefined)
})

check('usage readers accept only finite non-negative numbers', () => {
  assert.deepEqual(readTokenUsage({ uncachedInputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: undefined, outputTokens: 5 }), {
    uncachedInputTokens: 3,
    cacheReadTokens: 0,
    outputTokens: 5,
  })
  assert.equal(readTokenUsage({ uncachedInputTokens: -1, cacheReadTokens: 'x', outputTokens: Number.NaN }), undefined)
  assert.equal(readTokenUsage(null), undefined)
  assert.deepEqual(readSessionStats({ turns: 2, steps: 4, decodeMs: 100, decodeTokens: 50, llmMs: 90, toolMs: 10, bogus: 1 }), {
    turns: 2, steps: 4, decodeMs: 100, decodeTokens: 50, llmMs: 90, toolMs: 10,
  })
  assert.equal(readSessionStats({ turns: Infinity }), undefined)
  assert.deepEqual(readContextPressure({ pressureTokens: 178655, projectedTokens: 190000, contextWindow: 512000 }), {
    pressureTokens: 178655,
    projectedTokens: 190000,
    contextWindow: 512000,
  })
  assert.equal(readContextPressure({ pressureTokens: -5 }), undefined)
})

check('usageFromParts derives total/cache-hit/decode-speed (official accounting)', () => {
  const usage = usageFromParts({
    tokenUsage: { uncachedInputTokens: 1_000_000, cacheReadTokens: 165_000_000, cacheWriteTokens: 0, outputTokens: 5_000 },
    sessionStats: { turns: 3, steps: 7, decodeMs: 2_000, decodeTokens: 1_000 },
  })
  assert.equal(usage.totalTokens, 166_000_000)
  // cacheRead / total * 100 = 99.397... -> 99.4
  assert.equal(usage.cacheHitPercent, 99.4)
  assert.equal(usage.decodeTokensPerSecond, 500)
  assert.equal(usage.contextTokens, undefined)
  assert.equal(usage.contextWindow, undefined)
  // decode speed needs both values and a positive duration.
  assert.equal(usageFromParts({ sessionStats: { decodeTokens: 10, decodeMs: 0 } }).decodeTokensPerSecond, undefined)
  assert.equal(usageFromParts({}).totalTokens, undefined)
})

check('composer offers details for local counts, reported zeroes and partial usage', () => {
  const counts = buildComposerStats(undefined, 46, 2438)
  assert.deepEqual(counts.sessionDetail.rows, [
    { label: '对话轮数', value: '46 轮' }, { label: '执行步数', value: '2438 步' },
  ])
  assert.equal(counts.detail, undefined)
  assert.equal(buildComposerStats(undefined, 0, 0).sessionDetail, undefined)

  const zero = buildComposerStats({ sessionStats: { turns: 0, steps: 0 }, tokenUsage: { cacheWriteTokens: 0 } }, 0, 0)
  assert.equal(zero.sessionDetail.rows[1].value, '0 步')
  assert.deepEqual(zero.detail.rows, [{ label: '缓存写入', value: '0 tok' }])

  const speed = buildComposerStats({ historyStats: { turns: 4, steps: 8 }, decodeTokensPerSecond: 0 }, 2, 3)
  assert.equal(speed.steps, 8)
  assert.equal(speed.sessionDetail.rows.at(-1).value, '0 tok/s')
  assert.equal(speed.detail, undefined)

  const context = buildComposerStats({ contextTokens: 512 }, 3, 5)
  assert.equal(context.detail, undefined)
  assert.equal(context.contextDetail.percent, undefined)
  assert.match(context.contextDetail.tokensText, /512 tok/)
})

check('usageFromParts prioritizes contextPressure over history usage and model fallbacks', () => {
  const pressured = usageFromParts({
    contextPressure: { pressureTokens: 178655, projectedTokens: 190000, contextWindow: 512000 },
    contextTokens: 999,
    modelContextWindow: 256000,
    selection: { provider: 'deepseek', model: 'deepseek-chat' },
  })
  assert.equal(pressured.contextTokens, 178655)
  assert.equal(pressured.contextWindow, 512000)

  const historyFallback = usageFromParts({
    contextTokens: 178655,
    modelContextWindow: 256000,
    selection: { provider: 'deepseek', model: 'deepseek-chat' },
  })
  assert.equal(historyFallback.contextTokens, 178655)
  assert.equal(historyFallback.contextWindow, 256000)

  // projectedTokens is the second pressure fallback.
  assert.equal(usageFromParts({ contextPressure: { projectedTokens: 200000 } }).contextTokens, 200000)

  // Known-model fallback only for DeepSeek; unknown models are not guessed.
  assert.equal(knownContextWindow({ provider: 'deepseek', model: 'deepseek-reasoner' }), DEEPSEEK_CONTEXT_WINDOW)
  assert.equal(knownContextWindow({ provider: 'openai', model: 'gpt-5.2' }), undefined)
  assert.equal(knownContextWindow(undefined), undefined)
  assert.equal(usageFromParts({ selection: { provider: 'deepseek', model: 'deepseek-chat' } }).contextWindow, 512_000)
  assert.equal(usageFromParts({ selection: { provider: 'openai', model: 'gpt-5.2' } }).contextWindow, undefined)
})

check('latestUsageContextTokens reads the newest usage chunk and sums when total is absent', () => {
  const entries = [
    { event: { type: 'assistant/chunk', data: { chunk: { type: 'usage', usage: { totalTokens: 100 } } } } },
    { event: { type: 'assistant/chunk', data: { chunk: { type: 'text-delta', text: 'x' } } } },
    { event: { type: 'assistant/chunk', data: { chunk: { type: 'usage', usage: { totalTokens: 178655 } } } } },
  ]
  assert.equal(latestUsageContextTokens(entries), 178655)
  assert.equal(latestUsageContextTokens([
    { event: { type: 'assistant/chunk', data: { chunk: { type: 'usage', usage: { inputTokens: 150000, cacheReadTokens: 28000, outputTokens: 655 } } } } },
  ]), 178655)
  assert.equal(latestUsageContextTokens([{ event: { type: 'assistant/chunk', data: { chunk: { type: 'usage' } } } }]), undefined)
  assert.equal(latestUsageContextTokens([]), undefined)
})

check('readModelContextWindow reads raw catalog contextWindow fields defensively', () => {
  const catalog = {
    current: { provider: 'p', model: 'm1' },
    groups: [
      { id: 'g', name: 'G', models: [{ id: 'm1', name: 'M1', contextWindow: 256000 }, { id: 'm2', name: 'M2', maxContextTokens: 128000 }] },
    ],
  }
  assert.equal(readModelContextWindow(catalog, { provider: 'p', model: 'm1' }), 256000)
  assert.equal(readModelContextWindow(catalog, { provider: 'p', model: 'm2' }), 128000)
  assert.equal(readModelContextWindow(catalog, { provider: 'p', model: 'missing' }), undefined)
  assert.equal(readModelContextWindow(catalog, undefined), undefined)
  assert.equal(readModelContextWindow({ groups: [{ models: [{ id: 'm1', contextWindow: -1 }] }] }, { provider: 'p', model: 'm1' }), undefined)
})

check('MuxFrameMapper merges usage projections into usage/updated', () => {
  const mapper = new MuxFrameMapper()
  const projection = (key, value) => ({ rpcId: '', payload: { type: 'session/projection', sessionId: 's1', key, value } })
  const first = mapper.map(projection('tokenUsage', { uncachedInputTokens: 1_000_000, cacheReadTokens: 165_000_000, cacheWriteTokens: 0 }))
  assert.equal(first.length, 1)
  assert.equal(first[0].type, 'usage/updated')
  assert.equal(first[0].usage.totalTokens, 166_000_000)
  assert.equal(first[0].usage.cacheHitPercent, 99.4)
  const second = mapper.map(projection('sessionStats', { turns: 3, steps: 7, decodeMs: 2_000, decodeTokens: 1_000 }))
  assert.equal(second[0].usage.decodeTokensPerSecond, 500)
  // Earlier tokenUsage stays merged.
  assert.equal(second[0].usage.totalTokens, 166_000_000)
  const third = mapper.map(projection('contextPressure', { pressureTokens: 178655, contextWindow: 512000 }))
  assert.equal(third[0].usage.contextTokens, 178655)
  assert.equal(third[0].usage.contextWindow, 512000)
  assert.equal(third[0].usage.totalTokens, 166_000_000)
  // Title projection and unknown keys keep their old behaviour.
  assert.deepEqual(mapper.map(projection('title', 'T')), [{ type: 'session/updated', sessionId: 's1', title: 'T' }])
  assert.deepEqual(mapper.map(projection('permissions', { mode: 'ask' })), [])
  assert.deepEqual(mapper.map(projection('permissions', { currentValue: 'custom' })), [
    { type: 'session/permission', sessionId: 's1', preset: 'custom' },
  ])
  // Reset drops per-session usage state.
  mapper.reset('s1')
  assert.equal(mapper.map(projection('sessionStats', { turns: 1 }))[0].usage.totalTokens, undefined)
})

check('MuxFrameMapper caches live usage chunks as contextTokens', () => {
  const mapper = new MuxFrameMapper()
  const usageChunk = { rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type: 'assistant/chunk', seq: 9, time: 9, data: { chunk: { type: 'usage', usage: { totalTokens: 178655 } } } } } }
  const events = mapper.map(usageChunk)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'usage/updated')
  assert.equal(events[0].usage.contextTokens, 178655)
  // A following projection keeps the cached context size.
  const projected = mapper.map({ rpcId: '', payload: { type: 'session/projection', sessionId: 's1', key: 'tokenUsage', value: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 } } })
  assert.equal(projected[0].usage.contextTokens, 178655)
  assert.equal(projected[0].usage.totalTokens, 100)
  // Non-usage chunks stay silent.
  assert.deepEqual(mapper.map({ rpcId: '', payload: { type: 'session/event', sessionId: 's1', event: { type: 'assistant/chunk', seq: 10, time: 10, data: { chunk: { type: 'usage' } } } } }), [])
})

await checkAsync('sessionUsage never opens a session/history stream (regression)', async () => {
  const connection = makeConnection()
  let modelCalls = 0
  let historyCalls = 0
  connection.alpha = {
    sessionList: async () => [{
      sessionId: 's1',
      updatedAt: 1,
      running: false,
      blank: false,
      projections: {
        values: {
          tokenUsage: { uncachedInputTokens: 1_000_000, cacheReadTokens: 165_000_000, cacheWriteTokens: 0, outputTokens: 5_000 },
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
        },
      },
    }],
    sessionModels: async () => {
      modelCalls += 1
      return { current: { provider: 'deepseek', model: 'deepseek-chat' }, routable: true, groups: [], failures: [] }
    },
    sessionHistory: async () => {
      historyCalls += 1
      return { events: [], hasMore: false }
    },
  }
  const usage = await connection.sessionUsage('s1')
  assert.equal(usage.totalTokens, 166_000_000)
  assert.equal(usage.cacheHitPercent, 99.4)
  // No cached history page => contextTokens omitted, and NO history RPC/stream.
  assert.equal(usage.contextTokens, undefined)
  assert.equal(usage.contextWindow, 512_000) // DeepSeek fallback
  assert.equal(modelCalls, 1)
  assert.equal(historyCalls, 0)
  // A second poll also stays RPC-free.
  await connection.sessionUsage('s1')
  assert.equal(modelCalls, 1)
  assert.equal(historyCalls, 0)
})

await checkAsync('sessionUsage uses the usage chunk cached by the UI history load', async () => {
  const connection = makeConnection()
  let modelCalls = 0
  let historyCalls = 0
  connection.alpha = {
    sessionList: async () => [{
      sessionId: 's1',
      updatedAt: 1,
      running: false,
      blank: false,
      projections: { values: { tokenUsage: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 } } },
    }],
    sessionModels: async () => {
      modelCalls += 1
      return { current: { provider: 'deepseek', model: 'deepseek-chat' }, routable: true, groups: [], failures: [] }
    },
    sessionHistory: async () => {
      historyCalls += 1
      return {
        events: [{ event: { type: 'assistant/chunk', seq: 9, time: 9, data: { chunk: { type: 'usage', usage: { totalTokens: 178655 } } } } }],
        hasMore: false,
      }
    },
  }
  // The UI loads history for the open session first.
  await connection.history('s1')
  assert.equal(historyCalls, 1)
  const usage = await connection.sessionUsage('s1')
  assert.equal(usage.contextTokens, 178655)
  assert.equal(usage.totalTokens, 100)
  assert.equal(usage.contextWindow, 512_000)
  // sessionUsage itself added no history/model RPC (history() did one, catalog one).
  assert.equal(historyCalls, 1)
  assert.equal(modelCalls, 1)
  const again = await connection.sessionUsage('s1')
  assert.equal(again.contextTokens, 178655)
  assert.equal(historyCalls, 1)
  assert.equal(modelCalls, 1)
})

await checkAsync('RemoteConnection.sessionUsage prefers contextPressure and avoids fallback RPCs', async () => {
  const connection = makeConnection()
  let modelCalls = 0
  let historyCalls = 0
  connection.alpha = {
    sessionList: async () => [{
      sessionId: 's1',
      updatedAt: 1,
      running: false,
      blank: false,
      projections: {
        values: {
          tokenUsage: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 },
          sessionStats: { turns: 2, steps: 5, decodeMs: 1_000, decodeTokens: 300 },
          contextPressure: { pressureTokens: 178655, contextWindow: 512000 },
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
        },
      },
    }],
    sessionModels: async () => { modelCalls += 1; return { current: { provider: 'x', model: 'y' }, routable: false, groups: [], failures: [] } },
    sessionHistory: async () => { historyCalls += 1; return { events: [], hasMore: false } },
  }
  const usage = await connection.sessionUsage('s1')
  assert.deepEqual(usage, {
    tokenUsage: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 },
    sessionStats: { turns: 2, steps: 5, decodeMs: 1_000, decodeTokens: 300 },
    contextPressure: { pressureTokens: 178655, contextWindow: 512000 },
    contextTokens: 178655,
    contextWindow: 512000,
    totalTokens: 100,
    cacheHitPercent: 90,
    decodeTokensPerSecond: 300,
  })
  assert.equal(modelCalls, 0)
  assert.equal(historyCalls, 0)
})

// --- workspace file reads (markdown images / local links) -------------------

check('validateReadFileInput enforces workspace-relative paths and range bounds', () => {
  // Default length matches the Host's per-read cap (2 MiB), not 4 MiB.
  assert.equal(MAX_HOST_FILE_READ_BYTES, 2 * 1024 * 1024)
  assert.equal(MAX_FILE_READ_BYTES, MAX_HOST_FILE_READ_BYTES)
  assert.deepEqual(validateReadFileInput(' s1 ', ' xw-code-web/app/x.png '), {
    sessionId: 's1',
    path: 'xw-code-web/app/x.png',
    offset: 0,
    length: MAX_HOST_FILE_READ_BYTES,
  })
  assert.deepEqual(validateReadFileInput('s1', 'a/b c/d.png', { offset: 10, length: 20 }), {
    sessionId: 's1',
    path: 'a/b c/d.png',
    offset: 10,
    length: 20,
  })
  // Exactly 2 MiB is allowed (boundary).
  assert.equal(validateReadFileInput('s1', 'x.png', { length: MAX_HOST_FILE_READ_BYTES }).length, 2 * 1024 * 1024)
  for (const bad of ['', '   ', '/abs/x.png', '\\abs\\x.png', 'C:\\x.png', 'https://x/y.png', '../x.png', 'a/../../x.png', 'a\0b.png']) {
    assert.throws(() => validateReadFileInput('s1', bad), /path|workspace|relative/i, JSON.stringify(bad))
  }
  assert.throws(() => validateReadFileInput('', 'x.png'), /session id is required/i)
  assert.throws(() => validateReadFileInput('s1', 'x.png', { offset: -1 }), /offset/i)
  assert.throws(() => validateReadFileInput('s1', 'x.png', { offset: 1.5 }), /offset/i)
  assert.throws(() => validateReadFileInput('s1', 'x.png', { length: 0 }), /length/i)
  // Over-cap lengths are rejected locally (before an RPC) and mention chunking.
  assert.throws(
    () => validateReadFileInput('s1', 'x.png', { length: MAX_HOST_FILE_READ_BYTES + 1 }),
    /limited to 2097152 bytes.*offset/i,
  )
})

check('buildReadFileArgs uses workspaceFileScopeId (not sessionId) and a range', () => {
  const args = buildReadFileArgs({ sessionId: 's1', path: 'img/x.png', offset: 0, length: 3 })
  assert.deepEqual(args, { workspaceFileScopeId: 's1', path: 'img/x.png', range: { offset: 0, length: 3 } })
  assert.equal('sessionId' in args, false)
})

check('parseHostFileRead accepts the envelope/unwrapped/nested shapes defensively', () => {
  const value = { absolutePath: '/w/img/x.png', version: 'v1', bytes: 3, offset: 0, data: 'YWJj', eof: true }
  const expected = { path: 'img/x.png', absolutePath: '/w/img/x.png', bytes: 3, offset: 0, eof: true, data: 'YWJj' }
  assert.deepEqual(parseHostFileRead({ ok: true, value }, 'img/x.png'), expected)
  assert.deepEqual(parseHostFileRead(value, 'img/x.png'), expected)
  assert.deepEqual(parseHostFileRead({ ok: true, value: { value } }, 'img/x.png'), expected)
  // Gateway-restored binary data (Uint8Array) is re-encoded to base64.
  assert.deepEqual(parseHostFileRead({ ok: true, value: { ...value, data: new Uint8Array([97, 98, 99]) } }, 'img/x.png'), expected)
  // Missing eof derives from the reported file size.
  assert.equal(parseHostFileRead({ ok: true, value: { bytes: 3, offset: 0, data: '' } }, 'img/x.png').eof, false)
  assert.equal(parseHostFileRead({ ok: true, value: { bytes: 0, offset: 0, data: '' } }, 'img/x.png').eof, true)
  // Malformed payloads throw readable errors.
  assert.throws(() => parseHostFileRead({ ok: true, value: { offset: 0 } }, 'img/x.png'), /invalid file read result/i)
  assert.throws(() => parseHostFileRead({ ok: true, value: { offset: -1, data: '' } }, 'img/x.png'), /offset/i)
  assert.throws(() => parseHostFileRead({ ok: true, value: { offset: 0, bytes: -2, data: '' } }, 'img/x.png'), /file size/i)
  assert.throws(() => parseHostFileRead({ ok: true, value: { offset: 0, eof: 'yes', data: '' } }, 'img/x.png'), /EOF/i)
  assert.throws(() => parseHostFileRead(null, 'x.png'), /invalid file read result/i)
  // Host-side denial envelope surfaces its message.
  assert.throws(
    () => parseHostFileRead({ ok: false, error: { code: 'WORKSPACE_PATH_DENIED', message: 'outside the workspace' } }, 'x.png'),
    /outside the workspace/,
  )
})

await checkAsync('executeHostFileRead builds the readBytes request and parses the reply', async () => {
  const calls = []
  const result = await executeHostFileRead(async (endpoint, args) => {
    calls.push([endpoint, args])
    return { ok: true, value: { absolutePath: '/w/a.png', bytes: 1, offset: 0, data: 'AA==', eof: true } }
  }, 's1', 'a.png', { offset: 0, length: 1 })
  assert.deepEqual(calls, [['workspaceFiles/readBytes', {
    workspaceFileScopeId: 's1',
    path: 'a.png',
    range: { offset: 0, length: 1 },
  }]])
  assert.deepEqual(result, { path: 'a.png', absolutePath: '/w/a.png', bytes: 1, offset: 0, eof: true, data: 'AA==' })
})

await checkAsync('body images skip long non-image text and keep Markdown exclusions and gallery formats', async () => {
  const { extractImagePathsFromBody: paths } = await import(new URL('../ui/file-client.ts', lib))
  assert.deepEqual(paths('x'.repeat(262144) + '.log'), [])
  assert.deepEqual(paths('![a](a.png) b.WEBP c.svg d.avif e.ico f.bmp g.GIF x.jpg', ['b.WEBP']),
    ['c.svg', 'd.avif', 'e.ico', 'f.bmp', 'g.GIF', 'x.jpg'])
})

await checkAsync('tool images retain field priority, path boundaries and six unique local matches', async () => {
  const { extractImagePathsFromMessage: paths } = await import(new URL('../ui/file-client.ts', lib))
  assert.deepEqual(paths({
    toolInput: JSON.stringify({ 'ignore.png': ['./a.png', { file: 'C:\\path\\b.JPG' }] }),
    toolOutput: '//cdn/external.jpg ./a.png img/a.png-detail/c.gif /tmp/d.webp',
    toolCard: 'e.jpeg', toolDetail: 'f.PNG', text: 'g.png',
  }), ['a.png', 'C:/path/b.JPG', 'img/a.png-detail/c.gif', '/tmp/d.webp', 'e.jpeg', 'f.PNG'])
  assert.deepEqual(paths({
    toolInput: 'raw(prefixD:/folder/IMG.JPG)', toolOutput: '../x-y@2x.PNG,./a.png/also.gif,not.webpfoo',
    text: '截图:b.gif',
  }), ['D:/folder/IMG.JPG', '../x-y@2x.PNG', 'a.png/also.gif', 'b.gif'])
  assert.deepEqual(paths({ toolInput: JSON.stringify([[[[[['visible.png', ['too-deep.png']]]]]]]) }), ['visible.png'])
  assert.deepEqual(paths({ toolOutput: 'run.sh\n' + 'x'.repeat(256 * 1024) + '\nlast.png' }), ['last.png'])
  // Collecting every match and spreading them into an array used to overflow the call stack.
  const first = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png']
  assert.deepEqual(paths({ toolOutput: first.join(' ') + ' late.png'.repeat(150_000) }), first)
})

await checkAsync('file previews preserve split bytes, Unicode text and range limits', async () => {
  const { readFileWithCandidates } = await import(new URL('../ui/file-client.ts', lib))
  const raw = Buffer.from('A中🖼B')
  const offsets = []
  const client = {
    async readFile(_session, path, { offset, length }) {
      assert.ok(length <= 2 * 1024 * 1024)
      offsets.push(offset)
      const chunk = raw.subarray(offset, offset + Math.min(length, 3))
      return { path, offset, bytes: raw.length, data: chunk.toString('base64'), eof: offset + chunk.length === raw.length }
    },
  }
  const { file } = await readFileWithCandidates(client, 'sample', 'nested/a.png', {})
  assert.equal(file.content.type, 'image/png')
  assert.deepEqual(offsets, [0, 3, 6])
  assert.deepEqual(Buffer.from(await file.content.arrayBuffer()), raw)
  assert.equal(await file.content.text(), 'A中🖼B')
  const range = await readFileWithCandidates(client, 'sample', 'a.txt', {}, { offset: 1, length: 3 })
  assert.equal(await range.file.content.text(), '中')
  assert.deepEqual(offsets, [0, 3, 6, 1])
})

await checkAsync('RemoteConnection.readFile forwards through harness.remote.call and rejects bad input locally', async () => {
  const connection = makeConnection()
  const calls = []
  connection.alpha = {}
  connection.core = {
    rpc: async (method, params) => {
      calls.push([method, params])
      return { ok: true, value: { absolutePath: '/w/img/x.png', bytes: 3, offset: 0, data: 'YWJj', eof: true } }
    },
  }
  const read = await connection.readFile('s1', ' img/x.png ')
  assert.deepEqual(calls, [['harness.remote.call', {
    endpoint: 'workspaceFiles/readBytes',
    payload: {
      args: {
        workspaceFileScopeId: 's1',
        path: 'img/x.png',
        range: { offset: 0, length: MAX_HOST_FILE_READ_BYTES },
      },
    },
  }]])
  assert.deepEqual(read, { path: 'img/x.png', absolutePath: '/w/img/x.png', bytes: 3, offset: 0, eof: true, data: 'YWJj' })

  // Invalid paths never reach the Host.
  const before = calls.length
  await assert.rejects(connection.readFile('s1', '../etc/passwd'), /must not contain/i)
  await assert.rejects(connection.readFile('s1', '/abs.png'), /absolute path/i)
  assert.equal(calls.length, before)

  // Host-side denials surface a readable error.
  connection.core = { rpc: async () => ({ ok: false, error: { code: 'WORKSPACE_PATH_DENIED', message: 'The requested workspace path is outside the workspace.', details: {} } }) }
  await assert.rejects(connection.readFile('s1', 'x.png'), /outside the workspace/i)
})

// --- workspace directory listing (path prefix fallback) --------------------

check('normalizeWorkspaceDirPath normalizes and rejects unsafe directory paths', () => {
  assert.equal(normalizeWorkspaceDirPath(undefined), '.')
  assert.equal(normalizeWorkspaceDirPath(''), '.')
  assert.equal(normalizeWorkspaceDirPath(' . '), '.')
  assert.equal(normalizeWorkspaceDirPath('./a/b/'), 'a/b')
  assert.equal(normalizeWorkspaceDirPath('a//b///c'), 'a/b/c')
  assert.equal(normalizeWorkspaceDirPath('a\\b\\c'), 'a/b/c')
  assert.equal(normalizeWorkspaceDirPath('././xw-code-web/app'), 'xw-code-web/app')
  for (const bad of ['/abs', '\\abs', 'C:\\x', 'https://x/y', 'a/../b', '..', 'a\0b']) {
    assert.throws(() => normalizeWorkspaceDirPath(bad), /path|workspace|relative/i, JSON.stringify(bad))
  }
  assert.deepEqual(validateListDirInput(' s1 '), { sessionId: 's1', path: '.' })
  assert.deepEqual(validateListDirInput('s1', './xw-code-web//app/'), { sessionId: 's1', path: 'xw-code-web/app' })
  assert.throws(() => validateListDirInput('', '.'), /session id is required/i)
  assert.deepEqual(buildListDirArgs({ sessionId: 's1', path: 'a/b' }), { workspaceFileScopeId: 's1', path: 'a/b' })
})

check('parseWorkspaceEntries maps names/types/sizes with forward-slash paths', () => {
  const listing = {
    path: '.',
    entries: [
      { name: 'xw-code-web', type: 'directory' },
      { name: 'README.md', type: 'file', size: 123 },
      { name: 'big.bin', type: 'file', size: 'nope' },
      { name: '../escape', type: 'file' },
      { name: 'nested/name', type: 'file' },
      { type: 'file' },
      'not-a-record',
    ],
    truncated: false,
  }
  assert.deepEqual(parseWorkspaceEntries({ ok: true, value: listing }, '.'), [
    { name: 'xw-code-web', path: 'xw-code-web', isDirectory: true },
    { name: 'README.md', path: 'README.md', isDirectory: false, size: 123 },
    { name: 'big.bin', path: 'big.bin', isDirectory: false },
  ])
  // Unwrapped and nested shapes, plus a parent path.
  assert.deepEqual(parseWorkspaceEntries(listing, './xw-code-web/'), [
    { name: 'xw-code-web', path: 'xw-code-web/xw-code-web', isDirectory: true },
    { name: 'README.md', path: 'xw-code-web/README.md', isDirectory: false, size: 123 },
    { name: 'big.bin', path: 'xw-code-web/big.bin', isDirectory: false },
  ])
  assert.deepEqual(parseWorkspaceEntries({ ok: true, value: { value: listing } }, 'a/b'), parseWorkspaceEntries(listing, 'a/b'))
  // A real-world fallback: root listing reveals the workspace top-level dir.
  const root = parseWorkspaceEntries({
    ok: true,
    value: { path: '.', entries: [{ name: 'xw-code-web', type: 'directory' }, { name: 'other', type: 'directory' }] },
  })
  assert.deepEqual(root.filter(entry => entry.isDirectory).map(entry => entry.path), ['xw-code-web', 'other'])
  assert.throws(() => parseWorkspaceEntries({ ok: true, value: {} }, '.'), /invalid directory listing/i)
  assert.throws(() => parseWorkspaceEntries(null, '.'), /invalid directory listing/i)
  assert.throws(
    () => parseWorkspaceEntries({ ok: false, error: { code: 'WORKSPACE_UNAVAILABLE', message: 'The workspace is unavailable.', details: {} } }, '.'),
    /workspace is unavailable/i,
  )
})

await checkAsync('executeHostListDir builds workspaceFiles/list and maps the reply', async () => {
  const calls = []
  const entries = await executeHostListDir(async (endpoint, args) => {
    calls.push([endpoint, args])
    return { ok: true, value: { path: 'xw-code-web', entries: [{ name: 'app', type: 'directory' }] } }
  }, 's1', 'xw-code-web')
  assert.deepEqual(calls, [['workspaceFiles/list', { workspaceFileScopeId: 's1', path: 'xw-code-web' }]])
  assert.deepEqual(entries, [{ name: 'app', path: 'xw-code-web/app', isDirectory: true }])
})

await checkAsync('RemoteConnection.listDir forwards workspaceFiles/list and defaults to the root', async () => {
  const connection = makeConnection()
  const calls = []
  connection.alpha = {}
  connection.core = {
    rpc: async (method, params) => {
      calls.push([method, params])
      return { ok: true, value: { path: '.', entries: [{ name: 'xw-code-web', type: 'directory' }, { name: 'README.md', type: 'file', size: 10 }] } }
    },
  }
  const root = await connection.listDir('s1')
  assert.deepEqual(calls[0], ['harness.remote.call', {
    endpoint: 'workspaceFiles/list',
    payload: { args: { workspaceFileScopeId: 's1', path: '.' } },
  }])
  assert.deepEqual(root, [
    { name: 'xw-code-web', path: 'xw-code-web', isDirectory: true },
    { name: 'README.md', path: 'README.md', isDirectory: false, size: 10 },
  ])
  const nested = await connection.listDir('s1', ' ./xw-code-web/app/ ')
  assert.deepEqual(calls[1][1].payload.args, { workspaceFileScopeId: 's1', path: 'xw-code-web/app' })
  assert.equal(nested.length, 2)
  // Invalid paths never reach the Host.
  const before = calls.length
  await assert.rejects(connection.listDir('s1', '../etc'), /must not contain/i)
  assert.equal(calls.length, before)
})

// --- history stats / per-message usage / feedback --------------------------

const STATS_ENTRIES = [
  { event: { type: 'turn/start', seq: 1, time: 1000, data: { turn: 1 } } },
  { event: { type: 'step/start', seq: 2, time: 1100, data: { turn: 1, step: 1 } } },
  { event: { type: 'request/header', seq: 3, time: 1150, data: { header: { tools: [{ name: 'a' }, { name: 'b' }] } } } },
  {
    event: {
      type: 'assistant/message',
      seq: 4,
      time: 5000,
      data: {
        turn: 1,
        step: 1,
        message: { id: 'msg-1', content: [{ type: 'text', text: 'hello' }] },
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 1000, cacheReadTokens: 40 },
        stream: [{ type: 'reasoning-chunks', time0: 2100, dt: [10] }, { type: 'chunk', time: 2300 }, { type: 'chunk', time: 2400 }],
      },
    },
  },
  { event: { type: 'assistant/chunk', seq: 5, time: 5200, data: { chunk: { type: 'usage', usage: { totalTokens: 1000 } } } } },
  { event: { type: 'tool/call', seq: 6, time: 6000, data: { turn: 1, step: 1, callId: 'c1', name: 'shell', arguments: { cmd: 'ls' } } } },
  { event: { type: 'tool/result', seq: 7, time: 7500, data: { turn: 1, step: 1, callId: 'c1', message: { content: [{ type: 'text', text: 'ok' }] } } } },
  { event: { type: 'step/end', seq: 8, time: 8000, data: { turn: 1, step: 1 } } },
  { event: { type: 'turn/end', seq: 9, time: 8100, data: { turn: 1 } } },
]

check('foldHistory attaches usage/completedAt/turn/step and keeps Host message ids', () => {
  const messages = foldHistory(STATS_ENTRIES, 's1')
  const assistant = messages.find(message => message.role === 'assistant' && message.text === 'hello')
  assert.deepEqual(assistant, {
    id: 'msg-1',
    role: 'assistant',
    text: 'hello',
    usage: { inputTokens: 100, outputTokens: 50, totalTokens: 1000, cacheReadTokens: 40 },
    createdAt: 5000,
    completedAt: 5000,
    turn: 1,
    step: 1,
  })
  const tool = messages.find(message => message.role === 'tool')
  assert.equal(tool.turn, 1)
  assert.equal(tool.step, 1)
  assert.equal(tool.toolOutput, 'ok')
})

check('foldHistoryStats folds model/tool time, TTFT and decode speed', () => {
  const stats = foldHistoryStats(STATS_ENTRIES, { contextTokens: 1000, hasMore: false })
  assert.equal(stats.turns, 1)
  assert.equal(stats.steps, 1)
  assert.equal(stats.llmMs, 3900)       // 5000 - step/start 1100
  assert.equal(stats.ttftMs, 1000)      // first stream time 2100 - 1100
  assert.equal(stats.ttftSteps, 1)
  assert.equal(stats.decodeMs, 2900)    // 5000 - 2100
  assert.equal(stats.decodeTokens, 50)
  assert.equal(stats.toolMs, 1500)      // 7500 - 6000
  assert.equal(stats.windowScoped, false)
  assert.equal(foldHistoryStats(STATS_ENTRIES, { contextTokens: 1000, hasMore: true }).windowScoped, true)
})

check('foldHistoryStats estimates the context breakdown (tools/messages/system)', () => {
  const stats = foldHistoryStats(STATS_ENTRIES, { contextTokens: 1000 })
  const breakdown = stats.breakdown
  assert.equal(breakdown.estimated, true)
  assert.ok(breakdown.toolsTokens > 0)
  assert.ok(breakdown.messagesTokens > 0)
  assert.equal(breakdown.toolsTokens + breakdown.messagesTokens + breakdown.systemTokens, 1000)
  // Without a context size the breakdown is omitted (contextTokens comes from
  // the usage chunk in STATS_ENTRIES, so pass an explicit zero-ish page).
  const noContext = foldHistoryStats([{ event: { type: 'assistant/message', seq: 1, time: 10, data: { message: { content: [{ type: 'text', text: 'x' }] } } } }])
  assert.equal(noContext.breakdown, undefined)
})

check('sessionStatsFromHistory/mergeSessionStats prefer projected values', () => {
  const history = { turns: 2, steps: 3, llmMs: 100, toolMs: 50, ttftMs: 10, ttftSteps: 1, decodeMs: 40, decodeTokens: 4 }
  const mapped = sessionStatsFromHistory(history)
  assert.deepEqual(mapped, history)
  const projected = { turns: 9, steps: 10 }
  assert.deepEqual(mergeSessionStats(projected, history), { ...history, turns: 9, steps: 10 })
  assert.deepEqual(mergeSessionStats(projected, undefined), projected)
  assert.deepEqual(mergeSessionStats(undefined, history), history)
  assert.deepEqual(mergeSessionStats(undefined, undefined), undefined)
})

check('MuxFrameMapper publishes usage and message metadata for live assistant messages', () => {
  const mapper = new MuxFrameMapper()
  const events = mapper.map({
    rpcId: '',
    payload: {
      type: 'session/event',
      sessionId: 's1',
      event: {
        type: 'assistant/message',
        seq: 3,
        time: 300,
        data: {
          turn: 2,
          step: 4,
          message: { id: 'live-msg', content: [{ type: 'text', text: 'Hi' }] },
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 500 },
        },
      },
    },
  })
  assert.deepEqual(events.map(event => event.type), ['message/added', 'assistant/done', 'usage/updated'])
  assert.deepEqual(events[0].message, {
    id: 'live-msg',
    role: 'assistant',
    text: 'Hi',
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 500 },
    createdAt: 300,
    completedAt: 300,
    turn: 2,
    step: 4,
  })
  assert.equal(events[2].usage.contextTokens, 500)
})

await checkAsync('loadHistory caches historyStats and sessionUsage degrades to them on Host 0.6.4', async () => {
  const connection = makeConnection()
  let historyCalls = 0
  connection.alpha = {
    sessionList: async () => [{
      sessionId: 's1',
      updatedAt: 1,
      running: false,
      blank: false,
      projections: { values: { tokenUsage: { uncachedInputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 0 }, modelSelection: { provider: 'deepseek', model: 'deepseek-chat' } } },
    }],
    sessionModels: async () => ({ current: { provider: 'deepseek', model: 'deepseek-chat' }, routable: true, groups: [], failures: [] }),
    sessionHistory: async () => { historyCalls += 1; return { events: STATS_ENTRIES, hasMore: false } },
  }
  await connection.history('s1')
  assert.equal(historyCalls, 1)
  const stats = await connection.historyStats('s1')
  assert.equal(stats.llmMs, 3900)
  assert.equal(stats.breakdown.estimated, true)
  // No cache => empty stats, and no stream/RPC is started.
  assert.deepEqual(await connection.historyStats('other'), {})
  assert.equal(historyCalls, 1)

  const usage = await connection.sessionUsage('s1')
  assert.equal(usage.sessionStats.turns, 1)
  assert.equal(usage.sessionStats.steps, 1)
  assert.equal(usage.sessionStats.llmMs, 3900)
  assert.equal(usage.sessionStats.toolMs, 1500)
  assert.equal(usage.sessionStats.ttftMs, 1000)
  assert.equal(usage.sessionStats.ttftSteps, 1)
  assert.equal(usage.sessionStats.decodeMs, 2900)
  assert.equal(usage.sessionStats.decodeTokens, 50)
  // decodeTokensPerSecond derived from the history fallback (50 / 2.9s -> 17.2).
  assert.equal(usage.decodeTokensPerSecond, 17.2)
  assert.equal(usage.historyStats.llmMs, 3900)
  assert.equal(usage.contextTokens, 1000)
  // sessionUsage itself must not open a history stream.
  assert.equal(historyCalls, 1)
})

await checkAsync('RemoteConnection.setMessageFeedback validates input and calls the Host', async () => {
  const connection = makeConnection()
  const calls = []
  connection.alpha = {
    messageFeedbackPut: async (sessionId, messageId, rating) => {
      calls.push([sessionId, messageId, rating])
      return { messageId, rating, version: 'v1' }
    },
  }
  await connection.setMessageFeedback(' s1 ', ' msg-1 ', 'positive')
  await connection.setMessageFeedback('s1', 'msg-2', 'negative')
  assert.deepEqual(calls, [['s1', 'msg-1', 'positive'], ['s1', 'msg-2', 'negative']])
  await assert.rejects(connection.setMessageFeedback('s1', 'msg-3', 'meh'), /invalid feedback rating/i)
  await assert.rejects(connection.setMessageFeedback('', 'msg-3', 'positive'), /session id is required/i)
  await assert.rejects(connection.setMessageFeedback('s1', '  ', 'positive'), /message id is required/i)
  assert.equal(calls.length, 2)
})

// --- official DSH heuristic + context composition --------------------------

const HEADER_TOOLS = [{ name: 'shell', description: 'run a command' }, { name: 'read_file' }]

check('official token heuristic matches DSH estimate.js', () => {
  assert.equal(CHARS_PER_TOKEN, 4)
  assert.equal(ROLE_OVERHEAD, 4)
  // text/reasoning block = ceil(len/4)+4
  assert.equal(estimateContent([{ type: 'text', text: 'abcd' }]), 5)
  assert.equal(estimateContent([{ type: 'reasoning', text: 'abcde' }]), 6)
  assert.equal(estimateContent([{ type: 'text', text: '' }]), 4)
  // message = sum(blocks)+4
  assert.equal(estimateMessage([{ type: 'text', text: 'hello' }]), 10)
  // tool-call node = ceil(name/4)+ceil(args/4)+4 block +4 role
  const toolCall = surfaceNodeForEvent({ type: 'tool/call', data: { callId: 'c', name: 'shell', arguments: { cmd: 'ls' } } })
  assert.equal(toolCall.tokens, 2 + 3 + 4 + 4)
  // other/image block = 4+ceil(JSON/4)
  const image = { type: 'image', mediaType: 'image/png' }
  assert.equal(estimateStructuralBlock(image), 4 + Math.ceil(JSON.stringify(image).length / 4))
  // system = ceil(chars/4)+4
  assert.equal(estimateSystemMessage([{ type: 'text', text: 'abcd' }]), 5)
  assert.equal(estimateSystemMessage([]), 0)
  // tools = ceil(JSON/4)+4
  const tools = [{ name: 'shell' }]
  assert.equal(estimateToolsTokens(tools), Math.ceil(JSON.stringify(tools).length / 4) + 4)
  assert.equal(estimateToolsTokens([]), 0)
  assert.equal(estimateToolsTokens(undefined), 0)
})

check('official context composition: last system is system, other nodes are messages', () => {
  const entries = [
    { event: { type: 'system/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'abcd' }] } } } },
    { event: { type: 'system/message', seq: 2, data: { message: { content: [{ type: 'text', text: 'abcdefgh' }] } } } },
    { event: { type: 'request/header', seq: 3, data: { header: { tools: [{ name: 'shell' }] } } } },
    { event: { type: 'user/message', seq: 4, data: { message: { content: [{ type: 'text', text: 'hello' }] } } } },
    { event: { type: 'assistant/message', seq: 5, data: { message: { content: [{ type: 'text', text: 'hi' }, { type: 'reasoning', text: 'think' }] } } } },
    { event: { type: 'tool/call', seq: 6, data: { callId: 'c', name: 'shell', arguments: { cmd: 'ls' } } } },
    { event: { type: 'tool/result', seq: 7, data: { callId: 'c', message: { content: [{ type: 'text', text: 'ok' }] } } } },
    // stream chunks are not surface events and must not be priced.
    { event: { type: 'assistant/chunk', seq: 8, data: { chunk: { type: 'text-delta', text: 'stream' } } } },
  ]
  const estimate = foldSurfaceEstimate(entries)
  const olderSystem = estimateSystemMessage([{ type: 'text', text: 'abcd' }]) // 5
  const system = estimateSystemMessage([{ type: 'text', text: 'abcdefgh' }]) // last system: ceil(8/4)+4
  const user = estimateMessage([{ type: 'text', text: 'hello' }])
  const assistant = estimateMessage([{ type: 'text', text: 'hi' }, { type: 'reasoning', text: 'think' }])
  const toolCall = 2 + 3 + 4 + 4
  const toolResult = estimateMessage([{ type: 'text', text: 'ok' }])
  const toolsTokens = Math.ceil(JSON.stringify([{ name: 'shell' }]).length / 4) + 4
  // The official projection sums *_every_ surface node_ and then classifies the
  // last surviving system prompt as system; the rest (including superseded
  // system prompts still in the window) counts as messages.
  const surfaceTokens = olderSystem + system + user + assistant + toolCall + toolResult
  assert.equal(estimate.systemTokens, system)
  assert.equal(estimate.toolsTokens, toolsTokens)
  assert.equal(estimate.surfaceTokens, surfaceTokens)
  assert.deepEqual(composeContextBreakdown(estimate), {
    systemTokens: system,
    toolsTokens,
    messagesTokens: surfaceTokens - system,
    estimated: true,
  })
  // No system/message node => systemTokens is omitted, never fabricated from a
  // provider-pressure difference.
  const noSystem = foldSurfaceEstimate([
    { event: { type: 'user/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'hello' }] } } } },
  ])
  const noSystemBreakdown = composeContextBreakdown(noSystem)
  assert.deepEqual(noSystemBreakdown, { toolsTokens: 0, messagesTokens: 10, estimated: true })
  assert.equal('systemTokens' in noSystemBreakdown, false)
})

function messageEntry(seq, type, text) {
  return { event: { type, seq, time: seq, data: { message: { content: [{ type: 'text', text }] } } } }
}

check('foldSurfaceEstimate prunes shadowedSeqs and prices the compaction summary', () => {
  const bigA = messageEntry(1, 'user/message', 'A'.repeat(400))
  const bigB = messageEntry(2, 'assistant/message', 'B'.repeat(400))
  const small = messageEntry(3, 'user/message', 'C'.repeat(40))
  const prune = { event: { type: 'compaction/prune', seq: 4, time: 4, data: { shadowedSeqs: [1, 2], shadowedTokenCount: 216, shadowedRange: { start: 1, end: 2 } } } }
  const before = foldSurfaceEstimate([bigA, bigB, small])
  const after = foldSurfaceEstimate([small, prune, bigA, bigB]) // unordered input is sorted by seq
  const removedTokens = estimateMessage([{ type: 'text', text: 'A'.repeat(400) }])
    + estimateMessage([{ type: 'text', text: 'B'.repeat(400) }])
  assert.equal(before.surfaceTokens - after.surfaceTokens, removedTokens)
  assert.equal(after.surfaceTokens, estimateMessage([{ type: 'text', text: 'C'.repeat(40) }]))
  assert.equal(composeContextBreakdown(after).messagesTokens, after.surfaceTokens)

  // compaction/summary: shadowed range is removed and the summary is priced.
  const summary = { event: { type: 'compaction/summary', seq: 3, time: 3, data: { shadowedSeqs: [1, 2], summary: 'S'.repeat(80) } } }
  const summarized = foldSurfaceEstimate([bigA, bigB, summary])
  assert.equal(summarized.surfaceTokens, estimateMessage([{ type: 'text', text: 'S'.repeat(80) }]))
  assert.equal(summarized.systemTokens, undefined)
  // Empty summary removes without adding.
  const emptySummary = foldSurfaceEstimate([bigA, bigB, { event: { type: 'compaction/summary', seq: 3, data: { shadowedSeqs: [1, 2] } } }])
  assert.equal(emptySummary.surfaceTokens, 0)
  // shadowedRange fallback when shadowedSeqs is absent.
  const ranged = foldSurfaceEstimate([bigA, bigB, { event: { type: 'compaction/prune', seq: 3, data: { shadowedRange: { start: 1, end: 1 } } } }])
  assert.equal(ranged.surfaceTokens, estimateMessage([{ type: 'text', text: 'B'.repeat(400) }]))
})

check('foldSurfaceEstimate applies surfaceOp replace and drops pruned system prompts', () => {
  const system = { event: { type: 'system/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'S'.repeat(40) }] } } } }
  const user = messageEntry(2, 'user/message', 'U'.repeat(40))
  const replace = {
    event: {
      type: 'user/message',
      seq: 3,
      time: 3,
      surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
      data: { message: { content: [{ type: 'text', text: 'R'.repeat(40) }] } },
    },
  }
  const replaced = foldSurfaceEstimate([system, user, replace])
  // seq1 system replaced by the seq3 user message.
  assert.equal(replaced.systemTokens, undefined)
  assert.equal(replaced.surfaceTokens, estimateMessage([{ type: 'text', text: 'U'.repeat(40) }]) + estimateMessage([{ type: 'text', text: 'R'.repeat(40) }]))
  // Pruning the system prompt also drops systemTokens.
  const pruned = foldSurfaceEstimate([system, user, { event: { type: 'compaction/prune', seq: 3, data: { shadowedSeqs: [1] } } }])
  assert.equal(pruned.systemTokens, undefined)
  assert.equal(pruned.surfaceTokens, estimateMessage([{ type: 'text', text: 'U'.repeat(40) }]))
})


function surfacePage(seqs, { system = false, header = false, hasMore = true } = {}) {
  const events = seqs.map(seq => ({ event: { type: 'user/message', seq, time: seq, data: { message: { content: [{ type: 'text', text: 'x'.repeat(8) }] } } } }))
  const minSeq = Math.min(...seqs)
  if (system) events.push({ event: { type: 'system/message', seq: minSeq - 1, time: 1, data: { message: { content: [{ type: 'text', text: 'S'.repeat(40) }] } } } })
  if (header) events.push({ event: { type: 'request/header', seq: minSeq - 2, time: 1, data: { header: { tools: HEADER_TOOLS } } } })
  return { events, hasMore }
}

await checkAsync('contextBreakdown pages to the earliest history (official composition) and caches it', async () => {
  const connection = makeConnection()
  const calls = []
  connection.alpha = {
    sessionHistory: async (sessionId, beforeSeq, limit) => {
      calls.push([sessionId, beforeSeq, limit])
      if (beforeSeq === undefined) return surfacePage([100, 101], { hasMore: true })
      if (beforeSeq === 100) return surfacePage([50, 60], { system: true, header: true, hasMore: false })
      throw new Error(`unexpected beforeSeq ${beforeSeq}`)
    },
  }
  // The UI opens the session first (loads the newest window).
  await connection.history('s1')
  assert.equal(calls.length, 1)

  const breakdown = await connection.contextBreakdown('s1')
  const userMessageTokens = estimateMessage([{ type: 'text', text: 'x'.repeat(8) }]) // 6+4=10
  const systemTokens = estimateSystemMessage([{ type: 'text', text: 'S'.repeat(40) }])
  const toolsTokens = Math.ceil(JSON.stringify(HEADER_TOOLS).length / 4) + 4
  assert.deepEqual(breakdown, {
    systemTokens,
    toolsTokens,
    messagesTokens: userMessageTokens * 4,
    estimated: true,
  })
  // Paged from the window's earliest seq with 200-event unary pages.
  assert.deepEqual(calls[1], ['s1', 100, 200])

  // 5-minute cache: no repeated paging.
  assert.deepEqual(await connection.contextBreakdown('s1'), breakdown)
  assert.equal(calls.length, 2)
})

await checkAsync('contextBreakdown caps at 30 pages, omits unknown system and caches the result', async () => {
  const connection = makeConnection()
  let pageCalls = 0
  connection.alpha = {
    sessionHistory: async (_sessionId, beforeSeq) => {
      if (beforeSeq === undefined) return surfacePage([900, 901], { hasMore: true })
      pageCalls += 1
      return surfacePage([900 - pageCalls * 10, 900 - pageCalls * 10 + 1], { hasMore: true })
    },
  }
  await connection.history('s1')
  const breakdown = await connection.contextBreakdown('s1')
  assert.ok(breakdown !== undefined)
  assert.equal(breakdown.estimated, true)
  assert.equal('systemTokens' in breakdown, false)
  assert.ok(breakdown.messagesTokens > 0)
  assert.equal(pageCalls, 30)
  // Cached result: no further paging.
  await connection.contextBreakdown('s1')
  assert.equal(pageCalls, 30)
  // Unknown session => undefined without RPC.
  assert.equal(await connection.contextBreakdown('other'), undefined)
})

check('prune drops 200+ historical messages and the summary replaces them', () => {
  const entries = []
  for (let index = 1; index <= 200; index += 1) {
    entries.push(messageEntry(index, index % 2 === 1 ? 'user/message' : 'assistant/message', 'M'.repeat(100)))
  }
  const before = foldSurfaceEstimate(entries)
  const perMessage = estimateMessage([{ type: 'text', text: 'M'.repeat(100) }])
  assert.equal(before.surfaceTokens, perMessage * 200)
  const summaryText = 'S'.repeat(400)
  const after = foldSurfaceEstimate([
    ...entries,
    { event: { type: 'compaction/summary', seq: 201, data: { shadowedSeqs: entries.map(entry => entry.event.seq), summary: summaryText } } },
  ])
  const summaryPrice = estimateMessage([{ type: 'text', text: summaryText }])
  assert.equal(after.surfaceTokens, summaryPrice)
  // Massive drop: the compacted history is no longer in the surface.
  assert.ok(after.surfaceTokens < before.surfaceTokens / 10)
  // messagesTokens never exceeds the surface total and equals it without system.
  assert.equal(composeContextBreakdown(after).messagesTokens, after.surfaceTokens)
})

await checkAsync('large transcripts stay pinned for live follow only, without their raw event pages', async () => {
  const connection = makeConnection()
  let reads = 0
  connection.alpha = { sessionHistory: async id => {
    reads++
    return { events: [messageEntry(1, 'user/message', id === 'large' ? 'x'.repeat(1024 * 1024) : 'short')] }
  } }
  await connection.openSession('large')
  assert.equal((await connection.history('large'))[0].text.length, 1024 * 1024)
  assert.equal(reads, 1)
  assert.equal(connection.historyCache.get('large').events, undefined)
  await connection.closeSession()
  assert.equal(connection.historyCache.has('large'), false)
  await connection.openSession('small')
  await connection.closeSession()
  assert.equal((await connection.history('small'))[0].text, 'short')
  assert.equal(reads, 2)
})

check('priced pages retain only compact numeric contributions for long text and schemas', () => {
  const text = 'long'.repeat(100_000)
  const records = priceSurfacePage([
    messageEntry(2, 'user/message', text),
    { event: { type: 'request/header', seq: 3, data: { header: { tools: [{ description: text }] } } } },
  ])
  assert.equal(records.length, 2)
  assert.ok(JSON.stringify(records).length < 200)
})

await checkAsync('context paging stops as soon as the reader switches sessions', async () => {
  const connection = makeConnection()
  let reads = 0
  connection.alpha = { sessionHistory: async () => {
    reads++
    if (reads === 2) await connection.closeSession()
    return { events: [messageEntry(100 - reads, 'user/message', 'sample')], hasMore: true }
  } }
  await connection.openSession('s1')
  assert.equal(await connection.contextBreakdown('s1'), undefined)
  assert.equal(reads, 2)
})

await checkAsync('contextBreakdown applies compaction pruning across pages', async () => {
  const connection = makeConnection()
  connection.alpha = {
    sessionHistory: async (_sessionId, beforeSeq) => {
      if (beforeSeq === undefined) return { events: [
        messageEntry(100, 'user/message', 'x'.repeat(8)),
        { event: { type: 'compaction/prune', seq: 101, data: { shadowedSeqs: [1, 2] } } },
      ], hasMore: true }
      if (beforeSeq === 100) {
        return {
          events: [
            messageEntry(1, 'user/message', 'A'.repeat(400)),
            messageEntry(2, 'assistant/message', 'B'.repeat(400)),
          ],
          hasMore: false,
        }
      }
      throw new Error(`unexpected beforeSeq ${beforeSeq}`)
    },
  }
  await connection.history('s1')
  const breakdown = await connection.contextBreakdown('s1')
  // The older page is entirely shadowed: only the loaded window message remains.
  assert.equal(breakdown.messagesTokens, estimateMessage([{ type: 'text', text: 'x'.repeat(8) }]))
  assert.equal(breakdown.estimated, true)
})

// --- unified agent backends (Codex / ACP) -----------------------------------

check('agent backend ids are parsed from session prefixes', () => {
  assert.equal(sessionBackendFromId('codex:t1'), 'codex')
  assert.equal(sessionBackendFromId('claude:abc'), 'claude')
  assert.equal(sessionBackendFromId('opencode:x'), 'opencode')
  assert.equal(sessionBackendFromId('dsh-session-1'), 'harness')
  assert.equal(sessionBackendFromId('claude:'), 'harness')
  assert.deepEqual(splitAgentSessionId('codex:t1'), { backend: 'codex', nativeId: 't1' })
  assert.deepEqual(splitAgentSessionId('s1'), { nativeId: 's1' })
  assert.equal(agentCwdWorkspacePath(agentCwdWorkspaceId('claude', 'C:\\work\\proj'))?.path, 'C:\\work\\proj')
  assert.equal(agentCwdWorkspacePath('codex:project:p1'), undefined)
})

check('agentBackendsFromFeatures honours capabilities and workspace-type readiness', () => {
  const statuses = agentBackendsFromFeatures({
    remoteGateway: true,
    capabilities: [
      'harness.remote.v3',
      'codex.appserver.v1',
      'agent.acp.claude.v1',
      'agent.acp.cursor.v1',
    ],
    workspaceTypes: [
      { id: 'codex', capability: 'codex.appserver.v1', available: true },
      { id: 'claude', capability: 'agent.acp.claude.v1', available: true },
      { id: 'cursor', capability: 'agent.acp.cursor.v1', available: false },
    ],
  })
  const byBackend = new Map(statuses.map(status => [status.backend, status]))
  assert.equal(byBackend.get('harness')?.available, true)
  assert.equal(byBackend.get('codex')?.available, true)
  assert.equal(byBackend.get('claude')?.available, true)
  assert.equal(byBackend.get('cursor')?.available, false)
  assert.match(byBackend.get('cursor')?.reason ?? '', /not ready/i)
  assert.equal(byBackend.get('pi')?.available, false)
  assert.match(byBackend.get('pi')?.reason ?? '', /not enabled/i)
  // Legacy Host without workspaceTypes: capability presence is enough.
  const legacy = agentBackendsFromFeatures({ capabilities: ['harness.remote.v3', 'codex.appserver.v1'] })
  assert.equal(legacy.find(status => status.backend === 'codex')?.available, true)
})

check('Codex observation distinguishes native waiting flags, persisted turns and insufficient evidence', () => {
  const legacyRead = (status, turns = []) => ({thread:{status, turns}})
  assert.equal(codexObservedState(legacyRead({type:'active',activeFlags:['waitingOnApproval']})), 'waitingApproval')
  assert.equal(codexObservedState(legacyRead({type:'active',activeFlags:['waitingOnUserInput']})), 'waitingInput')
  const external = legacyRead({type:'notLoaded'}, [{status:'interrupted',completedAt:null}])
  assert.equal(codexObservedState(external), 'unknown')
  const orphan = legacyRead({type:'notLoaded'}, [{status:'inProgress',completedAt:null}])
  assert.equal(codexObservedState(orphan), 'unknown')
  assert.equal(codexObservedState({...orphan,externalTurnStatus:'inProgress',observedState:'unknown'}, 'active'), 'unknown')
  assert.equal(codexObservedState({...orphan,externalTurnStatus:'completed'}), 'idle')
  assert.equal(codexObservedState({...external,externalTurnStatus:'inProgress'}), 'active')
  for (const finished of ['completed','failed','interrupted']) {
    assert.equal(codexObservedState({...external,externalTurnStatus:finished}), 'idle')
  }
  assert.equal(codexObservedState({...external,observedState:'waitingApproval'}), 'waitingApproval')
  assert.equal(codexObservedState(legacyRead({type:'notLoaded'},[{status:'completed'}])), 'idle')
})

await checkAsync('Codex catalog activity refreshes only the recent page until membership changes or reconciliation is due', async () => {
  const connection = makeConnection()
  const row = (id, updatedAt) => ({id, name:id, cwd:'/repo', projectId:'p', updatedAt, status:{type:'idle'}})
  const head = Array.from({length:20}, (_, n) => row('t' + n, 100 - n))
  let older = [row('older', 10)]
  let cursor = 'older:1'
  let projectName = 'Original'
  const calls = []
  connection.core = {async rpc(method, request) {
    assert.equal(method, 'codex.app.call')
    calls.push(request.method + (request.params.cursor ? ':next' : ''))
    if (request.method === 'project/list') return {data:[{id:'p',name:projectName,roots:[{path:'/repo'}]}]}
    if (request.params.cursor) return {data:structuredClone(older)}
    assert.equal(request.params.limit, 20)
    return {data:structuredClone(head), nextCursor:cursor}
  }}
  const read = () => connection.listBackendCatalog('codex')
  const assertReads = full => {
    assert.deepEqual(calls.splice(0).sort(), full ? ['project/list','thread/list','thread/list:next'] : ['thread/list'])
  }
  const initial = await read()
  assertReads(true)
  const fullAt = connection.codexCatalogCache.refreshedAt
  const originalTail = initial.sessions.at(-1)
  const moved = head.pop()
  head.unshift({...moved, updatedAt:110, historyRevision:'7', status:{type:'active'}})
  cursor = 'older:2'
  projectName = 'Renamed'
  older[0].name = 'Changed outside the recent page'
  const active = await read()
  assertReads(false)
  assert.equal(active.sessions[0].sessionId, 'codex:t19')
  assert.equal(active.sessions[0].historyRevision, '7')
  assert.equal(active.sessions[0].running, true)
  assert.equal(active.workspaces[0].sessionIds[0], 'codex:t19')
  assert.equal(active.sessions.at(-1), originalTail)
  assert.equal(active.workspaces[0].title, 'Original')
  assert.equal(connection.codexCatalogCache.refreshedAt, fullAt)
  assert.equal(await read(), active)
  assertReads(false)
  connection.codexCatalogCache.refreshedAt = Date.now() - 60_001
  const reconciled = await read()
  assertReads(true)
  assert.equal(reconciled.workspaces[0].title, projectName)
  assert.equal(reconciled.sessions.at(-1).title, older[0].name)
  head[0] = {...head[0], cwd:'/another', projectId:null}
  const regrouped = await read()
  assertReads(true)
  assert.equal(regrouped.sessions[0].workspaceId, 'codex:cwd:%2Fanother')
  older = [head.pop(), ...older]
  head.unshift(row('new', 120))
  const expanded = await read()
  assertReads(true)
  assert.equal(expanded.sessions[0].sessionId, 'codex:new')
  assert.equal(expanded.sessions.length, 22)
})

check('codexCatalog maps projects/threads onto unified workspace/session shapes', () => {
  const catalog = codexCatalog(
    [
      { id: 't1', name: 'Chat one', cwd: 'C:\\work\\proj\\sub', updatedAt: 1_700_000_000, status: { type: 'idle' } },
      { id: 't2', cwd: 'D:\\other', updatedAt: 1_700_000_100, status: { type: 'notLoaded' }, observedState: 'unknown' },
    ],
    [{ id: 'p1', name: 'Proj', roots: [{ path: 'C:\\work\\proj' }], position: 0 }],
  )
  const workspaces = new Map(catalog.workspaces.map(workspace => [workspace.workspaceId, workspace]))
  assert.equal(workspaces.get('codex:project:p1')?.path, 'C:\\work\\proj')
  assert.equal(workspaces.get('codex:project:p1')?.backend, 'codex')
  assert.ok(workspaces.has(`codex:cwd:${encodeURIComponent('D:\\other')}`))
  const sessions = new Map(catalog.sessions.map(session => [session.sessionId, session]))
  assert.equal(sessions.get('codex:t1')?.workspaceId, 'codex:project:p1')
  assert.equal(sessions.get('codex:t1')?.backend, 'codex')
  assert.equal(sessions.get('codex:t1')?.running, false)
  assert.equal(sessions.get('codex:t2')?.running, undefined)
  assert.equal(sessions.get('codex:t1')?.cwd, 'C:\\work\\proj\\sub')
  assert.equal(sessions.get('codex:t2')?.workspaceId, `codex:cwd:${encodeURIComponent('D:\\other')}`)
})

check('Codex groups Windows drive and UNC variants while preserving original paths and POSIX case', () => {
  const paths = [
    'C:\\work\\proj\\sub', 'c:/WORK/Proj/sub/', 'C:\\work\\project',
    '\\\\Server\\Share\\App\\Src', '//server/share/app/src/',
    '/repo/App/src', '/repo/app/src', '/repo/Application',
  ]
  const threads = paths.map((cwd, i) => ({id:String(i), cwd, name:'thread ' + i, status:{type:'idle'}}))
  const projects = ['C:\\work\\proj\\', '\\\\Server\\Share\\App', '/repo/App'].map((path, i) =>
    ({id:'p' + i, name:'project ' + i, roots:[{path}]}))
  const {sessions} = codexCatalog(threads, projects)
  assert.deepEqual(sessions.map(row => row.cwd), paths)
  assert.deepEqual(sessions.map(row => row.workspaceId), [
    'codex:project:p0', 'codex:project:p0', 'codex:cwd:' + encodeURIComponent('C:\\work\\project'),
    'codex:project:p1', 'codex:project:p1',
    'codex:project:p2', 'codex:cwd:' + encodeURIComponent('/repo/app/src'), 'codex:cwd:' + encodeURIComponent('/repo/Application'),
  ])
  const fallback = codexCatalog(threads, [])
  assert.equal(fallback.workspaces.length, 6)
  assert.deepEqual(fallback.workspaces.find(group => group.path === paths[0]).sessionIds, ['codex:0','codex:1'])
  assert.deepEqual(fallback.workspaces.find(group => group.path === paths[3]).sessionIds, ['codex:3','codex:4'])
  assert.notEqual(fallback.sessions[5].workspaceId, fallback.sessions[6].workspaceId)
})

await checkAsync('ACP reads all projects with at most four concurrent calls and keeps limits through partial failures', async () => {
  const connection = makeConnection()
  connection.core = {}
  const paths = Array.from({length:17}, (_, i) => '/project-' + (i + 1))
  const calls = []
  let running = 0, peak = 0, round = 0
  connection.acpClient = () => ({
    async listWorkspaces() { return [...paths.map(path => ({path})), {}, {path:''}] },
    async listSessions(path, backend, limit) {
      calls.push([path, backend, limit])
      peak = Math.max(peak, ++running)
      // Yield while the other workers start. Let the first directory finish out of order.
      await Promise.resolve()
      if (path === paths[0]) await Promise.resolve()
      running--
      if (round === 1 && path === paths[12]) throw new Error('directory unavailable')
      const count = path === paths[12] && round === 0 ? 100 : 1
      return Array.from({length:count}, (_, i) => ({
        conversationId:path.slice(1) + '-' + i, title:'Round ' + round + ' message ' + i, updatedAt:i,
      }))
    },
  })
  const read = () => connection.listBackendCatalog('claude')
  const first = await read()
  assert.equal(peak, 4)
  assert.deepEqual(calls, paths.map(path => [path, 'claude', 100]))
  assert.deepEqual(first.workspaces.map(row => row.path), paths)
  assert.equal(first.sessions.length, 116)
  assert.equal(first.workspaces[12].sessionIds.length, 100)
  assert.equal(first.workspaces[12].sessionListLimit, 100)
  assert.equal(first.workspaces[16].sessionListLimit, undefined)
  const host = {deviceId:'pc', name:'Computer', online:true}
  const groups = buildSessionGroups({pc:{...first, host}}, 'pc', 'project-13', 'pc')
  assert.equal(groups.length, 1)
  assert.equal(groups[0].sessionListLimit, 100)
  assert.ok(groups[0].sessions.some(row => row.sessionId === 'claude:project-13-99'))
  round++
  const partial = await read()
  assert.deepEqual(partial.workspaces[12], first.workspaces[12])
  assert.equal(partial.sessions.find(row => row.sessionId === 'claude:project-13-99').title, 'Round 0 message 99')
  assert.equal(partial.sessions.find(row => row.sessionId === 'claude:project-17-0').title, 'Round 1 message 0')
  round++
  const recovered = await read()
  assert.equal(recovered.sessions.length, paths.length)
  assert.equal(recovered.workspaces[12].sessionListLimit, undefined)
  assert.deepEqual(recovered.workspaces[12].sessionIds, ['claude:project-13-0'])
  assert.equal(peak, 4)
})

check('ACP workspaces/sessions merge with native Harness lists without touching native ids', () => {
  const nativeWorkspace = { workspaceId: 'w1', title: 'Harness', path: '/repo', sessionIds: ['s1'] }
  const nativeSession = { sessionId: 's1', workspaceId: 'w1', title: 'Harness chat', backend: 'harness' }
  const acpWorkspace = { workspaceId: agentCwdWorkspaceId('claude', '/repo/claude'), title: 'claude', path: '/repo/claude', sessionIds: [], backend: 'claude' }
  const claudeSession = acpSessionInfo('claude', { conversationId: 'abc', title: 'Claude chat', updatedAt: 42 }, '/repo/claude', acpWorkspace.workspaceId)
  const merged = mergeAgentCatalogs([nativeWorkspace], [nativeSession], [acpWorkspace], [claudeSession])
  assert.deepEqual(merged.sessions.find(session => session.sessionId === 's1'), nativeSession)
  assert.equal(merged.sessions.find(session => session.sessionId === 'claude:abc')?.backend, 'claude')
  assert.equal(merged.sessions.find(session => session.sessionId === 'claude:abc')?.workspaceId, acpWorkspace.workspaceId)
  assert.equal(merged.workspaces.find(workspace => workspace.workspaceId === 'w1')?.title, 'Harness')
  // Duplicate workspace ids merge session ids instead of duplicating rows.
  const twice = mergeAgentCatalogs([nativeWorkspace], [], [{ ...nativeWorkspace, sessionIds: ['s2'] }], [])
  assert.equal(twice.workspaces.length, 1)
  assert.deepEqual(twice.workspaces[0].sessionIds.sort(), ['s1', 's2'])
})

check('DSH and Codex projects with the same ids keep their metadata, order and fold keys after a refresh', () => {
  const host = { deviceId: 'pc', name: 'Computer', online: true }
  const dsh = [
    { sessionId: 'd-a', workspaceId: 'a', title: 'DSH A', updatedAt: 10 },
    { sessionId: 'd-b', workspaceId: 'b', title: 'DSH B', updatedAt: 20 },
  ]
  const codex = [
    { sessionId: 'codex:a', workspaceId: 'a', title: 'Codex A', backend: 'codex', updatedAt: 30 },
    { sessionId: 'codex:b', workspaceId: 'b', title: 'Codex B', backend: 'codex', updatedAt: 5 },
  ]
  const asWorkspace = session => ({
    workspaceId: session.workspaceId, title: session.title, path: '/' + session.sessionId,
    backend: session.backend, sessionIds: [session.sessionId],
  })
  const catalog = mergeAgentCatalogs(dsh.map(asWorkspace), dsh, codex.map(asWorkspace), codex)
  const groups = sessions => buildSessionGroups({ pc: { ...catalog, host, sessions } }, 'all', '', 'pc')
  const before = groups(catalog.sessions)
  const after = groups(catalog.sessions.map(s => s.sessionId === 'codex:b' ? { ...s, updatedAt: 40 } : s))
  const source = (rows, backend) => rows.filter(g => g.backend === backend)
  const titles = rows => rows.map(g => g.workspaceTitle)
  assert.deepEqual(titles(source(before, 'harness')), ['DSH B', 'DSH A'])
  assert.deepEqual(titles(source(before, 'codex')), ['Codex A', 'Codex B'])
  assert.deepEqual(source(after, 'harness'), source(before, 'harness'))
  assert.deepEqual(titles(source(after, 'codex')), ['Codex B', 'Codex A'])
  assert.equal(new Set(before.map(g => g.key)).size, 4)
  for (const group of after) {
    assert.equal(group.sessions.length, 1)
    const session = group.sessions[0]
    assert.equal(group.workspacePath, '/' + session.sessionId)
    assert.equal(group.key, before.find(g => g.sessions[0].sessionId === session.sessionId).key)
  }
})

check('replacement pairings cannot inherit workspaces or sessions while the new catalog loads', () => {
  const host = { deviceId: 'pc', membershipId: 'first', identityKey: 'original' }
  const other = { ...host, deviceId: 'other' }
  const catalogs = {
    pc: { host, workspaces: [{ path: '/previous-pairing' }], sessions: [{ sessionId: 'old' }] },
    other: { host: other, workspaces: [], sessions: [] },
  }
  assert.equal(matchingCatalogs(catalogs, [{ ...host, name: 'renamed' }]), catalogs)
  for (const replacement of [{ membershipId: 'second' }, { identityKey: 'replaced' }]) {
    const next = matchingCatalogs(catalogs, [{ ...host, ...replacement }, other])
    assert.deepEqual(Object.keys(next), ['other'])
    assert.equal(next.other, catalogs.other)
    assert.equal(catalogs.pc.host, host)
  }
})

check('project recency follows the first real turn across incomplete and delayed catalogs', () => {
  const host = { deviceId: 'pc', name: 'Computer', online: true }
  const workspaces = ['a', 'b'].map(id => ({ workspaceId: id, title: id, path: '/' + id, sessionIds: [] }))
  const old = [{ sessionId: 'one', workspaceId: 'a', updatedAt: 10 }, { sessionId: 'two', workspaceId: 'b', updatedAt: 20 }]
  const fresh = { sessionId: 'new', workspaceId: 'a', updatedAt: 30 }
  const order = changes => buildSessionGroups({ pc: { host, workspaces, sessions: [...old, ...changes] } }, 'all', '', 'pc').map(group => group.workspaceId)
  const empty = reconcileSessionActivity([{ ...fresh, blank: true }], [fresh])
  assert.deepEqual(order(empty), ['b', 'a'])
  const active = reconcileSessionActivity(empty, [{ ...fresh, running: true }])
  assert.deepEqual(order(active), ['a', 'b'])
  assert.deepEqual(order(reconcileSessionActivity(active, [{ ...fresh, blank: true, updatedAt: 5 }])), ['a', 'b'])
})

check('legacy shared workspace metadata places each listed session under its own agent', () => {
  const host = { deviceId: 'pc', name: 'Computer', online: true }
  const workspace = { workspaceId: 'shared', title: 'Shared', path: '/shared', sessionIds: ['native', 'codex:old'] }
  const sessions = [
    { sessionId: 'native', workspaceId: 'shared', title: 'First' },
    { sessionId: 'codex:old', workspaceId: 'shared', title: 'Second', backend: 'codex' },
  ]
  const groups = buildSessionGroups({ pc: { host, workspaces: [workspace], sessions } }, 'pc', '', 'pc')
  assert.deepEqual(groups.map(g => [g.backend, g.workspaceTitle, g.sessions.map(s => s.sessionId)]).sort(), [
    ['codex', 'Shared', ['codex:old']], ['harness', 'Shared', ['native']],
  ])
  assert.notEqual(groups[0].key, groups[1].key)
})

check('Codex virtual history records fold into text/tool/reasoning chat messages', () => {
  const page = {
    header: { id: 'codex:t1' },
    hasMore: false,
    records: [
      { type: 'event', event: { type: 'user/message', seq: 1, time: 10, data: { message: { content: [{ type: 'text', text: 'hello' }] } } } },
      {
        type: 'event',
        event: {
          type: 'assistant/message',
          seq: 2,
          time: 20,
          data: {
            message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: 'hi' }] },
            turn: 1,
            step: 1,
          },
        },
      },
      { type: 'event', event: { type: 'tool/call', seq: 3, time: 30, data: { callId: 'c1', name: 'shell', arguments: { cmd: 'ls' } } } },
      { type: 'event', event: { type: 'tool/result', seq: 4, time: 40, data: { callId: 'c1', message: { content: [{ type: 'text', text: 'ok' }] } } } },
    ],
  }
  const messages = foldAgentHistory(codexHistoryEntries(page), 'codex:t1')
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'tool'])
  assert.equal(messages[0].text, 'hello')
  assert.equal(messages[1].text, 'hi')
  assert.equal(messages[1].reasoning, 'thinking')
  assert.equal(messages[2].toolOutput, 'ok')
})

check('ACP history transfer reply folds into chat messages', () => {
  const result = {
    events: [
      { event: { type: 'user/message', seq: 1, time: 10, data: { message: { content: [{ type: 'text', text: 'hi claude' }] } } } },
      { event: { type: 'assistant/message', seq: 2, time: 20, data: { message: { content: [{ type: 'text', text: 'hello!' }] } } } },
    ],
  }
  const messages = foldAgentHistory(acpHistoryEntries(result), 'claude:abc')
  assert.deepEqual(messages.map(message => [message.role, message.text]), [['user', 'hi claude'], ['assistant', 'hello!']])
  // Raw ACP `session/update` items degrade to plain text/tool rows.
  const fallback = acpEventsToMessages({
    events: [
      { event: { type: 'session/update', time: 10, params: { update: { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'part one ' }] } } } },
      { event: { type: 'session/update', time: 11, params: { update: { sessionUpdate: 'agent_message_chunk', content: [{ type: 'text', text: 'part two' }] } } } },
      { event: { type: 'session/update', time: 12, params: { update: { sessionUpdate: 'tool_call', title: 'Read file', content: [{ type: 'text', text: 'ok' }] } } } },
    ],
  }, 'claude:abc')
  assert.equal(fallback[0]?.text, 'part one part two')
  assert.equal(fallback[1]?.role, 'tool')
  assert.equal(fallback[1]?.toolOutput, 'ok')
})

check('Codex thread projection fallback maps messages and tool rows', () => {
  const messages = codexItemsToMessages([
    { id: 'm1', sessionId: 'codex:t1', backend: 'codex', kind: 'message', role: 'user', text: 'ask', nativeRef: {} },
    { id: 'm2', sessionId: 'codex:t1', backend: 'codex', kind: 'message', role: 'assistant', text: 'answer', nativeRef: {} },
    { id: 't1', sessionId: 'codex:t1', backend: 'codex', kind: 'tool', text: 'shell\n\nok', status: 'completed', nativeRef: {} },
  ], 'codex:t1')
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'tool'])
  assert.equal(messages[2].toolState, 'completed')
  assert.equal(messages[2].toolOutput, 'shell\n\nok')
})

await checkAsync('Codex handoff acts on the selected thread and never sends a prompt or forks', async () => {
  const connection = makeConnection()
  connection.currentSessionId = 'codex:t1'
  const calls = []
  connection.core = { rpc: async (method, envelope) => {
    calls.push([method, envelope])
    return { status: 'stopping', canRelease: false }
  } }
  await assert.rejects(connection.controlCodexSession('codex:other', 'release', 'old-turn'))
  assert.deepEqual(await connection.controlCodexSession('codex:t1', 'release', 'turn-1'), {
    status: 'stopping', canRelease: false,
  })
  assert.deepEqual(calls, [['codex.app.call', {
    method: 'dsh/threadWriteControl', params: { threadId: 't1', action: 'release', expectedTurnId: 'turn-1' },
  }]])
  connection.core.rpc = async () => { throw Object.assign(new Error('old Host'), { code: 'METHOD_NOT_ALLOWED' }) }
  assert.deepEqual(await connection.controlCodexSession('codex:t1', 'acquire'), { status: 'unsupported', canRelease: false })
  connection.core.rpc = async () => ({ status: 'ready' })
  await assert.rejects(connection.controlCodexSession('codex:t1', 'acquire'), /未能确认/)
})

await checkAsync('peer takeover keeps the live turn and steers only with its current controller', async () => {
  const connection = makeConnection()
  connection.currentSessionId = 'codex:t1'
  const calls = []
  connection.core = { rpc: async (method, request) => {
    if (method === 'codex.app.transfer.chunk') calls.push(JSON.parse(Buffer.from(request.data, 'base64').toString()))
    if (method === 'codex.app.transfer.commit') return { kind: 'inline', response: {} }
    if (method === 'codex.app.call') calls.push(request)
    if (request.method === 'dsh/threadWriteControl') return { status: 'busy', canRelease: true, canSteer: true, turnId: 'turn-1' }
    return {}
  } }
  const session = 'codex:t1'
  await connection.controlCodexSession(session, 'takeover', 'turn-1')
  assert.deepEqual(calls, [{ method: 'dsh/threadWriteControl', params: { threadId: 't1', action: 'takeover', expectedTurnId: 'turn-1' } }])
  await assert.rejects(connection.steerCodexTurn(session, 'old-turn', 'draft'), /草稿/)
  await connection.steerCodexTurn(session, 'turn-1', 'more', [{ mediaType: 'image/png', data: 'cGl4ZWw=' }])
  assert.deepEqual(calls[1], { method: 'turn/steer', params: {
    threadId: 't1', expectedTurnId: 'turn-1', input: [{ type: 'text', text: 'more' }, { type: 'image', mediaType: 'image/png', data: 'cGl4ZWw=' }],
  } })
  await connection.cancel(session)
  assert.deepEqual(calls[2], { method: 'turn/interrupt', params: { threadId: 't1', turnId: 'turn-1' } })
  connection.publishWriteControl(session, { canRelease: false, canTakeOver: true, turnId: 'turn-1' })
  await assert.rejects(connection.steerCodexTurn(session, 'turn-1', 'draft'), /草稿/)
  await assert.rejects(connection.cancel(session, 'stale-turn'), /这一轮已变化/)
  assert.equal(calls.length, 3)
  await connection.cancel(session, 'turn-1')
  assert.deepEqual(calls.slice(3), [
    { method: 'dsh/threadWriteControl', params: { threadId: 't1', action: 'takeover', expectedTurnId: 'turn-1' } },
    { method: 'turn/interrupt', params: { threadId: 't1', turnId: 'turn-1' } },
  ])
  connection.publishWriteControl(session, { canRelease: false, canTakeOver: true, turnId: 'turn-1' })
  connection.core.rpc = async (_method, request) => {
    assert.equal(request.method, 'dsh/threadWriteControl')
    connection.selectionGeneration++
    return { status: 'busy', canRelease: true, turnId: 'turn-1' }
  }
  await assert.rejects(connection.cancel(session, 'turn-1'), /重新确认/)
  connection.publishWriteControl(session, { canRelease: false, canQueue: true })
  connection.codexTurnByThread.set('t1', 'old-turn')
  await assert.rejects(connection.cancel(session), /独立的 Codex 窗口/)
})

await checkAsync('Codex queue shows the selected thread, distinguishes old Hosts and rejects stale reads', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  const row = { id:'q1', text:'hello', imageCount:1, canSteer:false, canRemove:true }
  let respond = () => ({supported:true, items:[row]})
  connection.core = { async rpc(method, envelope) {
    assert.equal(method, 'codex.app.call')
    assert.deepEqual(envelope, {method:'dsh/threadQueue/list', params:{threadId:'t1'}})
    return respond()
  } }
  assert.deepEqual(await connection.codexQueue(session), {supported:true,items:[row]})
  respond = () => ({supported:true,items:[{...row,canEdit:true},{...row,id:'q2',canEdit:'true'}]})
  assert.deepEqual((await connection.codexQueue(session)).items.map(item => item.canEdit), [true, undefined])
  await assert.rejects(connection.codexQueue('codex:t2'), /会话已切换/)
  respond = () => { throw Object.assign(new Error('older Host'), {code:'METHOD_NOT_ALLOWED'}) }
  assert.deepEqual(await connection.codexQueue(session), {supported:false,items:[]})
  respond = () => { throw new Error('network unavailable') }
  await assert.rejects(connection.codexQueue(session), /network unavailable/)
  respond = () => ({supported:true,items:[{...row,id:null}]})
  await assert.rejects(connection.codexQueue(session), /无法识别/)
  respond = () => { connection.selectionGeneration++; return {supported:true,items:[row]} }
  await assert.rejects(connection.codexQueue(session), /会话已切换/)
})

await checkAsync('Codex queue edits read the complete text and update only that revision without retries', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  const original = {text:'原文'.repeat(500) + '\n末尾', revision:'v1', imageCount:2}
  const updated = original.text + ' 已编辑'
  const writes = []
  let read = () => original
  let write = () => ({updated:true})
  connection.core = {async rpc(name, {method,params}) {
    assert.equal(name, 'codex.app.call')
    if (method === 'dsh/threadQueue/readEdit') {
      assert.deepEqual(params, {threadId:'t1',itemId:'q1'})
      return read()
    }
    assert.equal(method, 'dsh/threadQueue/update')
    writes.push(params)
    return write()
  }}
  assert.deepEqual(await connection.readCodexQueueEdit(session, 'q1'), original)
  read = () => ({...original, revision:''})
  await assert.rejects(connection.readCodexQueueEdit(session, 'q1'), /无法识别/)
  read = () => { connection.selectionGeneration++; return original }
  await assert.rejects(connection.readCodexQueueEdit(session, 'q1'), /会话已切换/)
  const save = () => connection.updateCodexQueue(session, 'q1', updated, original.revision)
  await assert.rejects(connection.updateCodexQueue('codex:t2', 'q1', updated, 'v1'), /会话已切换/)
  await assert.rejects(connection.updateCodexQueue(session, 'q1', updated, ''), /重新打开/)
  await save()
  assert.deepEqual(writes, [{threadId:'t1',itemId:'q1',text:updated,revision:'v1'}])
  write = () => ({updated:false})
  await assert.rejects(save(), /未能确认/)
  write = () => { throw Object.assign(new Error('lost response'), {code:'RPC_TIMEOUT'}) }
  await assert.rejects(save(), /lost response/)
  assert.equal(writes.length, 3)
})

await checkAsync('Codex queue changes use native item IDs and ambiguous mutations are never replayed', async () => {
  const connection = makeConnection()
  connection.currentSessionId = 'codex:t1'
  const methods = []
  connection.core = { async rpc(_name, {method,params}) {
    methods.push(method)
    assert.deepEqual(params, {threadId:'t1', itemId:'native-1', ...(method.endsWith('/steer') && {expectedTurnId:'turn-1'})})
    if (method.endsWith('/remove')) return {deleted:false}
    throw Object.assign(new Error('lost response'), {code:'RPC_TIMEOUT'})
  } }
  await assert.rejects(connection.manageCodexQueue('codex:t2', 'native-1', 'remove'), /会话已切换/)
  await assert.rejects(connection.manageCodexQueue('codex:t1', 'native-1', 'steer'), /刷新队列/)
  await assert.rejects(connection.manageCodexQueue('codex:t1', 'native-1', 'steer','turn-1'), /lost response/)
  await connection.manageCodexQueue('codex:t1', 'native-1', 'remove')
  assert.deepEqual(methods, ['dsh/threadQueue/steer','dsh/threadQueue/remove'])
  connection.core.rpc = async () => ({steered:false})
  await assert.rejects(connection.manageCodexQueue('codex:t1', 'native-1', 'steer','turn-1'), /离开队列/)
})

await checkAsync('explicit Codex follow-up intent is honored or rejected without a legacy send', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.codexStream = {}
  let calls = 0
  let lastBehavior
  connection.core = { async rpc(_name, {method,params}) {
    assert.equal(method,'dsh/submitInput')
    calls++
    lastBehavior = params.followUpBehavior
    return {clientUserMessageId:params.clientUserMessageId, status:'queued'}
  } }
  await assert.rejects(connection.submitCodexInput(session,'next',[],'queue'), /草稿已保留/)
  assert.equal(calls, 0)
  connection.state = 'connected'
  connection.features = {capabilities:['xw.codex.queue-management.v1','xw.codex.submit-input.v1']}
  assert.equal(await connection.submitCodexInput(session,'next',[],'alternate'), 'queued')
  assert.equal(lastBehavior, 'alternate')
  connection.core.rpc = async (_name, {method}) => {
    assert.equal(method,'dsh/submitInput')
    throw Object.assign(new Error('extension unavailable'), {code:'METHOD_NOT_ALLOWED'})
  }
  await assert.rejects(connection.submitCodexInput(session,'later',[],'queue'), /草稿已保留/)
})

await checkAsync('native window queue retries one request ID and requires its matching receipt', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.publishWriteControl(session, { canRelease: false, canQueue: true })
  const requests = []
  connection.core = { rpc: async (_method, { method, params }) => {
    assert.equal(method, 'dsh/queueExternalTurn')
    requests.push(params)
    if (requests.length === 1) throw Object.assign(new Error(), { code: 'CODEX_QUEUE_UNCONFIRMED' })
    return { status: 'queued', clientUserMessageId: requests.length === 2 ? 'mismatched' : params.clientUserMessageId }
  } }
  await assert.rejects(connection.queueExternalCodexTurn(session, '文字'), /核对会话记录/)
  await assert.rejects(connection.queueExternalCodexTurn(session, '文字'), /尚未确认/)
  await connection.queueExternalCodexTurn(session, '文字')
  assert.deepEqual(requests[0].input, [{ type: 'text', text: '文字' }])
  const id = requests[0].clientUserMessageId
  assert.match(id, /^[\da-f-]{36}$/)
  assert.deepEqual(requests.map(item => item.clientUserMessageId), [id, id, id])
  await connection.queueExternalCodexTurn(session, '文字')
  assert.notEqual(requests[3].clientUserMessageId, id)
  connection.publishWriteControl(session, { canRelease: true })
  await assert.rejects(connection.queueExternalCodexTurn(session, '文字'), /重新检查/)
  assert.equal(requests.length, 4)
})

await checkAsync('automatic Codex submit keeps its ID on an ambiguous receipt and never falls back on timeout', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.codexStream = {}
  connection.state = 'connected'
  connection.features = {capabilities:['xw.codex.submit-input.v1','xw.codex.service-tier.v1']}
  connection.codexModels.set('t1', {model:'test-model', reasoningEffort:'high', serviceTier:'priority'})
  const calls = []
  connection.core = { rpc: async (_method, {method, params}) => {
    assert.equal(method, 'dsh/submitInput')
    assert.deepEqual(params.input, [{type:'text', text:'same draft'}])
    assert.equal(params.model, 'test-model')
    assert.equal(params.effort, 'high')
    assert.equal(params.serviceTier, 'priority')
    calls.push(params.clientUserMessageId)
    if (calls.length === 1) throw Object.assign(new Error('lost'), {code:'RPC_TIMEOUT'})
    return {clientUserMessageId:calls.length === 2 ? 'mismatched' : params.clientUserMessageId, status:'queued'}
  } }
  await assert.rejects(connection.submitCodexInput(session, 'same draft'), /核对会话记录/)
  await assert.rejects(connection.submitCodexInput(session, 'same draft'), /核对会话记录/)
  assert.equal(await connection.submitCodexInput(session, 'same draft'), 'queued')
  assert.equal(new Set(calls).size, 1)
  assert.equal(await connection.submitCodexInput(session, 'same draft'), 'queued')
  assert.notEqual(calls[0], calls.at(-1))
})

await checkAsync('a retry survives reload, but a later accepted draft or explicit discard starts a fresh submission', async () => {
  const original = globalThis.sessionStorage
  const storage = new Map()
  globalThis.sessionStorage = {
    get length() { return storage.size }, key: index => [...storage.keys()][index],
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  }
  const ids = []
  const send = async (text, lost, draftId, session = 'codex:t1') => {
    const client = makeConnection()
    client.currentSessionId = session
    client.codexStream = {}
    client.state = 'connected'
    client.features = { capabilities: ['xw.codex.submit-input.v1'] }
    client.core = { rpc: async (_, { params }) => {
      ids.push(params.clientUserMessageId)
      if (lost) throw Object.assign(new Error('lost'), { code: 'RPC_TIMEOUT' })
      return { clientUserMessageId: params.clientUserMessageId, status: 'started' }
    } }
    const result = client.submitCodexInput(session, text, [], undefined, draftId)
    if (lost) await assert.rejects(result, /核对会话记录/)
    else assert.equal(await result, 'started')
    return ids.at(-1)
  }
  try {
    const first = await send('继续', true)
    const other = await send('继续', true, undefined, 'codex:other')
    const answer = encodeCodexQuestionReplies([{ id: 'q', title: 'how?', answer: 'A' }])
    await send(answer, false)
    assert.equal(await send('继续', true), first)
    const lostAnswer = await send(answer, true)
    await send('先做 B', false)
    assert.notEqual(await send('继续', false), first)
    assert.equal(await send(answer, false), lostAnswer)
    assert.equal(await send('继续', false, undefined, 'codex:other'), other)

    const draft = new PromptDrafts().get('host', 'codex:t1')
    draft.update({ text: '继续' })
    const abandoned = await send('继续', true, draft.snapshot().draftId)
    draft.update({ text: '' })
    draft.update({ text: '继续' })
    const replacement = await send('继续', true, draft.snapshot().draftId)
    assert.notEqual(replacement, abandoned)
    assert.equal(await send('继续', false, draft.snapshot().draftId), replacement)
    assert.equal(storage.size, 0)
  } finally {
    if (original === undefined) delete globalThis.sessionStorage
    else globalThis.sessionStorage = original
  }
})

check('late acknowledgements and rejected intervening messages preserve newer uncertain attempts without storage', () => {
  const client = makeConnection()
  const next = (text, draft) => client.inputReceipt('xwCode.submit.v1', 't1', text, [], draft)
  const earlier = next('继续')
  next('another').clear()
  assert.equal(next('继续').id, earlier.id)
  const replacement = next('继续', 'fresh')
  earlier.accepted()
  assert.equal(next('继续', 'fresh').id, replacement.id)
  next('B', 'fresh').accepted()
  const another = next('继续', 'fresh')
  assert.notEqual(another.id, replacement.id)
  another.accepted()
})

await checkAsync('automatic submit on last-generation Host takes over and steers once on Send, then queues to independent native window', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.codexStream = {}
  const methods = []
  let native = false
  connection.core = {rpc: async (_method, {method, params}) => {
    methods.push(method)
    if (method === 'dsh/submitInput') throw Object.assign(new Error('older host'), {code:'METHOD_NOT_ALLOWED'})
    if (method === 'dsh/threadWriteControl') {
      if (native) return {status:'external', canQueue:true, canRelease:false}
      if (params.action === 'acquire') return {status:'busy', canRelease:false, canTakeOver:true, turnId:'live'}
      assert.equal(params.expectedTurnId, 'live')
      return {status:'busy', canSteer:true, canRelease:true, turnId:'live'}
    }
    if (method === 'dsh/queueExternalTurn') return {status:'queued', clientUserMessageId:params.clientUserMessageId}
    assert.equal(method, 'turn/steer')
    assert.equal(params.expectedTurnId, 'live')
    return {}
  }}
  assert.equal(await connection.submitCodexInput(session, 'first draft'), 'steered')
  assert.deepEqual(methods.splice(0), ['dsh/submitInput','dsh/threadWriteControl','dsh/threadWriteControl','turn/steer'])
  native = true
  assert.equal(await connection.submitCodexInput(session, 'second draft'), 'queued')
  assert.deepEqual(methods, ['dsh/submitInput','dsh/threadWriteControl','dsh/queueExternalTurn'])
  methods.length = 0
  connection.state = 'connected'
  connection.features = { capabilities: ['xw.host-capabilities.v1', 'xw.codex.native-queue.v1'] }
  assert.equal(await connection.submitCodexInput(session, 'declared queue only'), 'queued')
  assert.deepEqual(methods, ['dsh/threadWriteControl','dsh/queueExternalTurn'])
})

await checkAsync('legacy input distinguishes an external writer from a finishing turn and dispatches only after a grant', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.codexStream = {}
  connection.observedCodexState = 'idle'
  let statuses = ['external']
  const methods = []
  connection.prompt = async (id, text) => {
    assert.equal(id, session)
    assert.equal(text, 'legacy status draft')
    methods.push('prompt')
  }
  connection.core = { rpc: async (_method, {method}) => {
    methods.push(method)
    if (method === 'dsh/submitInput') throw Object.assign(new Error('older Host'), {code:'METHOD_NOT_ALLOWED'})
    if (method === 'dsh/threadWriteControl') {
      assert.ok(statuses.length, 'unexpected extra acquisition')
      return {status:statuses.shift(), canRelease:false}
    }
    assert.fail('unexpected RPC: ' + method)
  } }
  await assert.rejects(connection.submitCodexInput(session, 'legacy status draft'), /localhost:8080.*原窗口队列/)
  assert.deepEqual(methods.splice(0), ['dsh/submitInput', 'dsh/threadWriteControl'])
  statuses = ['busy', 'busy']
  await assert.rejects(connection.submitCodexInput(session, 'legacy status draft'), /本轮结束后/)
  assert.deepEqual(methods.splice(0), ['dsh/submitInput', 'dsh/threadWriteControl', 'dsh/threadWriteControl'])
  statuses = ['busy', 'ready']
  assert.equal(await connection.submitCodexInput(session, 'legacy status draft'), 'started')
  assert.deepEqual(methods, ['dsh/submitInput', 'dsh/threadWriteControl', 'dsh/threadWriteControl', 'prompt'])
})

await checkAsync('legacy in-flight message is not resubmitted across a Host upgrade after a disconnect', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.codexStream = {}
  connection.newCodexThreads.add('t1')
  const methods = []
  connection.core = {rpc: async (_method, {method}) => {
    methods.push(method)
    throw Object.assign(new Error('lost'), {code:method === 'dsh/submitInput' ? 'METHOD_NOT_ALLOWED' : 'TRANSPORT_CLOSED'})
  }}
  await assert.rejects(connection.submitCodexInput(session, 'draft'))
  assert.deepEqual(methods, ['dsh/submitInput','turn/start'])
  await assert.rejects(connection.submitCodexInput(session, 'draft'), /核对原会话记录/)
  assert.equal(methods.length, 2)
})

await checkAsync('retry of an unconfirmed legacy queue submission goes back to that queue with its original ID', async () => {
  const connection = makeConnection()
  const session = 'codex:t1'
  connection.currentSessionId = session
  connection.codexStream = {}
  const attempts = []
  const ids = []
  connection.core = {rpc: async (_method, {method, params}) => {
    attempts.push(method)
    if (method === 'dsh/submitInput') throw Object.assign(new Error('older host'), {code:'METHOD_NOT_ALLOWED'})
    if (method === 'dsh/threadWriteControl') return {status:'external', canRelease:false, canQueue:true}
    ids.push(params.clientUserMessageId)
    if (ids.length === 1) throw Object.assign(new Error('lost'), {code:'RPC_TIMEOUT'})
    return {status:'queued', clientUserMessageId:params.clientUserMessageId}
  }}
  await assert.rejects(connection.submitCodexInput(session, 'queued instruction'))
  connection.publishWriteControl(session, {canRelease:true})
  assert.equal(await connection.submitCodexInput(session, 'queued instruction'), 'queued')
  assert.equal(new Set(ids).size, 1)
  assert.deepEqual(attempts, ['dsh/submitInput', 'dsh/threadWriteControl', 'dsh/queueExternalTurn', 'dsh/queueExternalTurn'])
})

await checkAsync('a cancelled handset acquire returns a late idle claim before a new request', async () => {
  const connection = makeConnection()
  connection.currentSessionId = 'codex:t1'
  const calls = []
  let grant
  connection.core = { rpc: async (_method, { params }) => {
    calls.push([params.threadId, params.action])
    if (calls.length === 1) await new Promise(resolve => { grant = resolve })
    return params.action === 'acquire' ? { status: 'ready', canRelease: true } : { status: 'released', canRelease: false }
  } }
  const controller = new AbortController()
  const first = connection.controlCodexSession('codex:t1', 'acquire', undefined, controller.signal)
  controller.abort()
  const next = connection.controlCodexSession('codex:t1', 'acquire')
  assert.deepEqual(calls, [['t1', 'acquire']])
  grant()
  await assert.rejects(first, { name: 'AbortError' })
  assert.deepEqual(await next, { status: 'ready', canRelease: true })
  assert.deepEqual(calls, [['t1', 'acquire'], ['t1', 'release'], ['t1', 'acquire']])
})

await checkAsync('connection guards agent sessions from Harness-only APIs', async () => {
  const connection = makeConnection()
  assert.deepEqual(await connection.sessionUsage('codex:t1'), {})
  assert.deepEqual(await connection.historyStats('codex:t1'), {})
  assert.equal(await connection.contextBreakdown('claude:abc'), undefined)
  connection.features = {
    remoteGateway: true,
    capabilities: ['harness.remote.v3', 'codex.appserver.v1', 'agent.acp.claude.v1'],
    workspaceTypes: [
      { id: 'codex', capability: 'codex.appserver.v1', available: true },
      { id: 'claude', capability: 'agent.acp.claude.v1', available: true },
    ],
  }
  connection.alpha = {}
  const backends = await connection.agentBackends()
  assert.equal(backends.find(status => status.backend === 'codex')?.available, true)
  assert.equal(backends.find(status => status.backend === 'claude')?.available, true)
  assert.equal(backends.find(status => status.backend === 'cursor')?.available, false)
})

check('connection failures explain which side to check in Chinese', () => {
  assert.match(connectionIssue(new Error('Failed to fetch'), 'directory'), /登录地址/)
  assert.match(connectionIssue(new Error('The Host did not answer in time.'), 'host'), /电脑响应超时/)
  assert.match(connectionIssue(new Error('Connection timed out'), 'directory'), /电脑列表超时/)
  assert.match(connectionIssue(new Error('Your session expired. Sign in again.'), 'host'), /重新登录/)
  assert.match(connectionIssue(new Error('noise handshake failed'), 'host'), /无法连接这台电脑.*XW Code/)
})

function hostPoolFixture({ listHosts, onDirectory } = {}) {
  const hosts = ['studio', 'office'].map(deviceId => ({ deviceId, name: deviceId, online: true, membershipId: 'm', identityKey: deviceId }))
  const calls = []
  function channel() {
    const listeners = new Set()
    let state = 'disconnected'
    const emit = (next, error) => { state = next; listeners.forEach(fn => fn(next, error)) }
    return {
      emit,
      getState: () => state,
      onState(fn) { listeners.add(fn); return () => listeners.delete(fn) },
      async connect(host) { calls.push(host.deviceId); emit('connecting'); await this.gate; emit('connected') },
      async disconnect() { calls.push('disconnect'); await this.closing; emit('disconnected') },
      dispose() { calls.push('dispose'); assert.equal(listeners.size, 0) },
    }
  }
  const root = { ...channel(), supportsMultiHost: true, createHostClient() { if (this.supportsMultiHost) return channel() } }
  const pool = new HostConnections(root, listHosts ?? (async () => hosts), onDirectory ?? (() => {}))
  return { root, pool, hosts, calls }
}

await checkAsync('a disconnect as a handshake resolves cannot leave the Host falsely connected', async () => {
  const { root, pool, hosts: [host], calls } = hostPoolFixture()
  const connect = root.connect.bind(root)
  root.connect = async target => {
    await connect(target)
    if (calls.length === 1) queueMicrotask(() => root.emit('disconnected', new Error('Host timed out')))
  }
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await assert.rejects(pool.open(host), /响应超时/)
    assert.equal(pool.snapshot()[0].state, 'error')
    mock.timers.tick(HOST_RETRY_DELAYS[0])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [host.deviceId, host.deviceId])
    assert.equal(pool.snapshot()[0].state, 'connected')
    assert.equal(pool.snapshot()[0].error, undefined)
  } finally {
    mock.timers.reset()
    await pool.clear()
  }
})

await checkAsync('transport recovery cancels a queued reconnect and still watches for the next outage', async () => {
  const { root, pool, hosts: [host], calls } = hostPoolFixture()
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await pool.open(host)
    root.emit('disconnected')
    root.emit('connected')
    mock.timers.tick(HOST_RETRY_DELAYS[0])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [host.deviceId])
    root.emit('disconnected')
    mock.timers.tick(HOST_RETRY_DELAYS[0])
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [host.deviceId, host.deviceId])
  } finally {
    mock.timers.reset()
    await pool.clear()
  }
})

await checkAsync('a background retry cannot restore a computer removed while the directory was loading', async () => {
  const gate = Promise.withResolvers()
  const published = []
  let directory = gate.promise
  const { root, pool, hosts: [a, b] } = hostPoolFixture({
    listHosts: () => directory, onDirectory: rows => published.push(rows),
  })
  try {
    await pool.open(a)
    await pool.open(b)
    root.emit('disconnected')
    const retry = pool.open(a, true)
    await Promise.resolve()
    pool.invalidateDirectory()
    await pool.remove(b.deviceId)
    gate.resolve([a, b])
    assert.equal(await retry, root)
    assert.deepEqual(published, [])
    assert.equal(pool.has(b), false)
    directory = Promise.resolve([a])
    root.emit('disconnected')
    assert.equal(await pool.open(a, true), root)
    assert.deepEqual(published, [[a]])
  } finally {
    await pool.clear()
  }
})

await checkAsync('an offline retry keeps the last Host failure until that channel recovers or is replaced', async () => {
  const { pool, hosts, calls } = hostPoolFixture()
  const [a, b] = hosts
  try {
    const active = await pool.open(a)
    const background = await pool.open(b)
    const status = () => pool.snapshot().find(item => item.host.deviceId === b.deviceId)
    background.emit('disconnected', new Error('The Host did not answer in time.'))
    const reason = status().error
    assert.match(reason, /电脑响应超时/)
    background.emit('disconnected')
    assert.equal(status().error, reason)

    hosts[1] = { ...b, online: false }
    const retry = pool.open(b, true)
    await Promise.resolve()
    assert.equal(status().state, 'connecting')
    assert.equal(status().error, reason)
    await assert.rejects(retry, /当前离线/)
    assert.match(status().error, /当前离线/)
    assert.equal(status().lastHostError, reason)
    assert.deepEqual(calls, [a.deviceId, b.deviceId])
    assert.equal(await pool.open(a), active)
    assert.equal(pool.snapshot()[0].error, undefined)
    assert.equal(pool.snapshot()[0].lastHostError, undefined)

    hosts[1] = b
    const restored = pool.open(b, true)
    await Promise.resolve()
    assert.match(status().error, /当前离线/)
    assert.equal(status().lastHostError, reason)
    assert.equal(await restored, background)
    assert.equal(status().error, undefined)
    assert.equal(status().lastHostError, undefined)

    background.emit('disconnected', new Error('Failed to fetch'))
    assert.match(status().error, /登录地址/)
    const next = pool.open({ ...b, membershipId: 'new' })
    assert.equal(status().error, undefined)
    assert.equal(status().lastHostError, undefined)
    await next
  } finally {
    await pool.clear()
  }
})

await checkAsync('a pending Host does not block another, duplicate opens share the pending connection', async () => {
  const { root, pool, hosts: [a, b], calls } = hostPoolFixture()
  const gate = Promise.withResolvers()
  root.gate = gate.promise
  const first = pool.open(a)
  const again = pool.open(a)
  const second = await pool.open(b)
  assert.notEqual(root, second)
  assert.deepEqual(pool.snapshot().map(row => row.state), ['connecting', 'connected'])
  gate.resolve()
  assert.equal(await first, root)
  assert.equal(await again, root)
  await pool.remove(a.deviceId)
  assert.equal(await pool.open(b), second)
  assert.deepEqual(calls, ['studio', 'office', 'disconnect'])
  await pool.clear()
  assert.equal(pool.snapshot().length, 0)
  assert.equal(calls.at(-1), 'dispose')
})

await checkAsync('a new pairing retires its previous channel and ignores late handshake events', async () => {
  const { root, pool, hosts: [a, b] } = hostPoolFixture()
  await pool.open(a)
  const gate = Promise.withResolvers()
  const pending = pool.open(b)
  const old = pool.snapshot()[1].client
  old.gate = gate.promise
  await Promise.resolve()
  const next = { ...b, membershipId: 'replacement' }
  const replacement = await pool.open(next)
  assert.notEqual(replacement, old)
  gate.resolve()
  await assert.rejects(pending, /中断/)
  assert.equal(pool.has(b), false)
  assert.equal(await pool.open(next), replacement)
  assert.equal(await pool.open(a), root)
  await pool.clear()
})

await checkAsync('a Relay downgrade retains only the selected Host and serializes legacy switches', async () => {
  const { root, pool, hosts: [a, b], calls } = hostPoolFixture()
  await pool.open(a)
  await pool.open(b)
  const closing = Promise.withResolvers()
  root.closing = closing.promise
  root.supportsMultiHost = false
  pool.reconcileRelay(b)
  const selected = pool.open(b)
  await Promise.resolve()
  assert.deepEqual(calls, ['studio', 'office', 'disconnect', 'dispose'])
  closing.resolve()
  assert.equal(await selected, root)
  assert.equal(await pool.open(a), root)
  assert.deepEqual(calls.slice(4), ['office', 'disconnect', 'studio'])
  assert.deepEqual(pool.snapshot().map(row => row.host.deviceId), ['studio'])
  await pool.clear()
})

await checkAsync('host recovery refreshes the exact device and coalesces clicks during a handshake', async () => {
  const host = { deviceId: 'studio', name: 'Studio', online: true, identityKey: 'old' }
  const updated = { ...host, identityKey: 'fresh' }
  const gate = Promise.withResolvers()
  const calls = []
  const recovery = new HostReconnect({
    async listHosts() { calls.push('list'); return [{ ...host, deviceId: 'other' }, updated] },
    async connect(entry) { calls.push(entry.identityKey); await gate.promise },
  }, {
    attempting() {}, hosts() {}, connected(entry) { calls.push(entry.deviceId) }, failed(error) { throw error },
  }, [])
  recovery.watch(host)
  const first = recovery.retry()
  assert.equal(recovery.retry(), first)
  gate.resolve()
  await first
  assert.deepEqual(calls, ['list', 'fresh', 'studio'])
})

await checkAsync('a remembered host recovers automatically after a prolonged outage without switching devices', async () => {
  const host = { deviceId: 'studio', name: 'Studio', online: false }
  const other = { deviceId: 'other', name: 'Other', online: true }
  const restored = Promise.withResolvers()
  let failures = 0, reads = 0
  const connections = []
  const recovery = new HostReconnect({
    async listHosts() { reads++; return [other, { ...host, online: reads >= 5 }] },
    async connect(entry) { connections.push(entry.deviceId) },
  }, {
    attempting() {}, hosts() {}, connected() { restored.resolve() },
    failed(error, stage) {
      assert.match(error.message, /Studio/)
      assert.equal(stage, 'directory')
      failures++
    },
  }, [0, 0])
  recovery.watch(host)
  await recovery.retry(host)
  let timeout
  try {
    await Promise.race([restored.promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('automatic recovery stopped')), 1000)
    })])
  } finally {
    clearTimeout(timeout)
    recovery.clear()
  }
  assert.deepEqual([failures, reads], [5, 5])
  assert.deepEqual(connections, ['studio'])
})

await checkAsync('a replaced connection yields until its user explicitly reconnects', async () => {
  const host = { deviceId:'studio', online:true }
  let connections = 0
  const errors = []
  const recovery = new HostReconnect({
    async listHosts() { return [host] }, async connect() { connections++ },
  }, { attempting() {}, hosts() {}, connected() {}, failed(e) { errors.push(e.message) } }, [0])
  recovery.watch(host)
  recovery.schedule()
  const replaced = toReadableError(Object.assign(new Error('WebSocket 4003'), {code:'CONNECTION_REPLACED'}))
  recovery.schedule(replaced)
  recovery.schedule()
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(connections, 0)
  assert.deepEqual(errors, [replaced.message])
  await recovery.retry()
  assert.equal(connections, 1)
  recovery.clear()
})

await checkAsync('a rate-limited presence read reports the server failure, not an offline device', async () => {
  const server = new ServerApi('http://127.0.0.1')
  server.request = async path => path === '/api/v1/devices' ? {items:[{deviceId:'studio',role:'host'}]} : {identityKey:'key',membershipId:'m'}
  const limited = new ServerApiError(429, 'RATE_LIMITED', 'Too many requests')
  server.presence = async () => { throw limited }
  await assert.rejects(server.hosts(), error => error === limited)
  assert.match(connectionIssue(toReadableError(limited), 'directory'), /过于频繁/)
})

await checkAsync('settings reads one directory snapshot and the picker tolerates a host removed mid-read', async () => {
  const api = new ServerApi('http://127.0.0.1')
  const rows = ['previous', 'current'].map(deviceId => ({ deviceId, role: 'host', name: 'studio', online: false }))
  const calls = []
  api.request = async path => {
    calls.push(path)
    if (path === '/api/v1/devices') return { items: rows }
    if (path.endsWith('/previous')) throw new ServerApiError(404, 'DEVICE_NOT_FOUND', 'Removed')
    if (path.endsWith('/presence')) return { deviceId: 'current', online: true }
    return { name: 'studio', identityKey: 'key', membershipId: 'membership' }
  }
  assert.deepEqual((await api.hostSummaries()).map(row => row.deviceId), ['previous', 'current'])
  assert.deepEqual(calls, ['/api/v1/devices'])
  calls.length = 0
  const summaries = await api.hostSummaries(['current'])
  assert.deepEqual(calls, ['/api/v1/devices', '/api/v1/devices/current'])
  assert.equal(summaries[0].identityKey, undefined)
  assert.equal(summaries[1].identityKey, 'key')
  assert.equal(summaries[1].membershipId, 'membership')
  assert.equal((await api.hostSummaries(['previous']))[0].identityKey, undefined)
  assert.deepEqual((await api.hosts()).map(row => [row.deviceId, row.online]), [['current', true]])
})

await checkAsync('explicit disconnect cancels delayed retries and ignores a stale directory response', async () => {
  const host = { deviceId: 'studio', online: true }
  const reading = Promise.withResolvers(), directory = Promise.withResolvers()
  let reads = 0, handshakes = 0
  const recovery = new HostReconnect({
    async listHosts() { reads++; reading.resolve(); return directory.promise },
    async connect() { handshakes++ },
  }, { attempting() {}, hosts() {}, connected() {}, failed(error) { throw error } }, [0])
  recovery.watch(host)
  recovery.schedule()
  recovery.clear()
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(reads, 0)
  recovery.watch(host)
  const pending = recovery.retry()
  await reading.promise
  recovery.clear()
  directory.resolve([host])
  await pending
  assert.deepEqual([reads, handshakes], [1, 0])
})

await checkAsync('concurrent clients share a relay socket byte budget for large transfers', async () => {
  const socket = { readyState: 1, bufferedAmount: 0 }
  const chunk = 48 * 1024
  const frameBytes = Math.ceil(chunk / 3) * 4 + 512
  const sent = []
  async function transfer() {
    for (let i = 0; i < 155; i++) {
      await waitForRelayCapacity(socket, chunk)
      sent.push(performance.now())
    }
  }
  await Promise.all([transfer(), transfer()])
  assert.ok(sent.length * frameBytes > 16 * 1024 * 1024)
  let first = 0
  for (let last = 0; last < sent.length; last++) {
    while (sent[last] - sent[first] >= 1000) first++
    assert.ok((last - first + 1) * frameBytes < 16 * 1024 * 1024, 'one-second relay byte limit')
  }
  socket.readyState = 3
  await assert.rejects(waitForRelayCapacity(socket, chunk), /closed/)
})

const failures = results.filter(line => line.startsWith('FAIL'))
console.log(results.join('\n'))
if (failures.length > 0) {
  console.error(`\n${failures.length} smoke check(s) failed`)
  process.exit(1)
}
console.log('\nLIB SMOKE PASSED')
