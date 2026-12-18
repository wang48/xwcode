import assert from 'node:assert/strict'

export async function verifyHostPairingIsolation(browser, prepare) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, () => {
    window.desktopSettings = { reportPendingDrafts: pending => { window.pendingDraft = pending } }
    const client = window.__dshClient
    client.previewHistory = undefined
    client.history = async () => [{ id: 'old-host-reply', role: 'assistant', text: 'Previous pairing' }]
  })
  try {
    const session = root + ' [data-session-id="codex:other"]'
    const other = root + ' [data-session-id="s-3"]'
    await page.click(session)
    await page.waitForFunction(() => Object.keys(localStorage).some(key =>
      key.startsWith('remote.history.v1:') && localStorage.getItem(key).includes('Previous pairing')))
    const input = '[data-testid="composer-input"]'
    await page.type(input, 'unsent on previous host')
    assert.equal(await page.$eval(input, el => el.value), 'unsent on previous host')
    assert.equal(await page.evaluate(() => window.pendingDraft), true)
    await page.evaluate(() => {
      for (const running of [true, false]) window.__dshClient.emit({ type: 'session/updated', sessionId: 's-3', running })
    })
    await page.waitForSelector(other + '[data-state="unread"]')
    await page.evaluate(async () => {
      const client = window.__dshClient
      const list = client.listHosts.bind(client)
      client.listHosts = async () => (await list()).map(host => ({ ...host, membershipId: 'new-pairing' }))
      client.history = () => new Promise(resolve => { window.finishNewPairing = resolve })
      await client.disconnect()
    })
    await page.waitForSelector('[data-message-id="old-host-reply"]', { hidden: true })
    await page.waitForSelector(session, { visible: true })
    await page.click(session)
    await page.waitForFunction(() => typeof window.finishNewPairing === 'function')
    assert.equal(await page.$('[data-message-id="old-host-reply"]'), null,
      'the previous pairing must never supply a transcript while the new one loads')
    assert.equal(await page.$eval(other, el => el.dataset.state), 'idle', 'unread state belongs to the previous pairing')
    await page.evaluate(() => window.finishNewPairing([{ id: 'new-host-reply', role: 'assistant', text: 'Current pairing' }]))
    await page.waitForSelector('[data-message-id="new-host-reply"]', { visible: true })
    assert.equal(await page.$eval(input, el => el.value), '', 'do not restore an unsent draft into a replacement pairing')
    assert.equal(await page.evaluate(() => window.pendingDraft), false, 'retired drafts must not block desktop updates')
  } finally { await ctx.close() }
}

export async function verifyIndependentCatalogs(browser, prepare) {
  const { ctx, page, root } = await prepare(browser, true, 'ready', false, () => {
    const client = window.__dshClient
    const sessions = client.listSessions.bind(client)
    const workspaces = client.listWorkspaces.bind(client)
    const gate = new Promise(resolve => { window.resumeHarness = resolve })
    window.reads = { harness: 0, codex: 0 }
    client.listBackendCatalog = async backend => {
      const revision = ++window.reads[backend]
      if (backend === 'harness' && revision === 1) await gate
      return {
        workspaces: (await workspaces()).filter(row => row.backend === backend),
        sessions: (await sessions()).filter(row => row.backend === backend).map(row =>
          revision > 1 ? { ...row, title: 'Updated ' + row.sessionId } : row),
      }
    }
    // The aggregate APIs share their underlying reads, but wait for every source.
    let combined
    const all = () => combined ??= Promise.all(['harness', 'codex'].map(client.listBackendCatalog))
    client.listWorkspaces = async () => (await all()).flatMap(rows => rows.workspaces)
    client.listSessions = async () => (await all()).flatMap(rows => rows.sessions)
  })
  try {
    // prepare waits for the first Codex row. At this point DSH is still blocked.
    const harness = root + ' [data-session-id="s-3"]'
    assert.equal(await page.$(harness), null)
    await page.waitForSelector(root + ' [aria-label="会话列表同步中"]', { visible: true })
    assert.deepEqual(await page.evaluate(() => window.reads), { harness: 1, codex: 1 })
    await page.evaluate(() => {
      for (let i = 0; i < 5; i++) window.__dshClient.emit({ type: 'catalog/changed', backend: 'harness' })
      window.resumeHarness()
    })
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('Updated s-3'), {}, harness)
    await page.waitForSelector(root + ' [aria-label="会话列表已同步"]', { visible: true })
    assert.deepEqual(await page.evaluate(() => window.reads), { harness: 2, codex: 1 },
      'a burst of changes during startup schedules one follow-up read for that source only')
  } finally { await ctx.close() }
}

// Runs inside the test browser. Both paths pay the same latency for a history read.
function installDelayedHistory(passive) {
  const client = window.__dshClient
  const ids = ['codex:other', 's-3']
  const delay = () => new Promise(resolve => setTimeout(resolve, 400))
  const stamp = Date.now()
  let revision = 1
  window.syncOpened = []
  const open = client.openSession.bind(client)
  client.openSession = async (...args) => {
    window.syncOpened.push(args[0])
    return open(...args)
  }
  const list = client.listSessions.bind(client)
  client.listSessions = async () => (await list()).map(s => ids.includes(s.sessionId)
    ? { ...s, updatedAt: stamp + revision, historyRevision: String(revision), running: false } : s)
  const catalog = client.listBackendCatalog.bind(client)
  window.syncInitialCatalog = {}
  window.syncDiscoveryMs = {}
  client.listBackendCatalog = async backend => {
    const next = await catalog(backend)
    if (revision === 1) {
      const now = performance.now()
      const prior = window.syncInitialCatalog[backend]
      window.syncInitialCatalog[backend] = { first: prior?.first ?? now, last: now }
    } else {
      window.syncDiscoveryMs[backend] ??= Math.round(performance.now() - window.syncChangeAt)
    }
    return next
  }
  const body = (id, version) => [{ id: 'reply-' + id, role: 'assistant', text: 'Remote reply ' + id + ' v' + version,
    turn: 1, createdAt: stamp, assistantPhase: 'final_answer' }]
  client.history = async id => { await delay(); return body(id, revision) }
  window.previewModes = {}
  client.previewHistory = passive ? async (id, signal, options) => {
    window.previewModes[id] = options ?? null
    const atRead = revision
    await delay()
    signal.throwIfAborted()
    return body(id, atRead).map(row => ({ ...row,
      codexAsyncQuestions: [{ id: 'stale-question', title: 'Preview-only question', options: [] }] }))
  } : undefined
  window.finishRemoteTurn = (notify = true) => {
    revision++
    window.syncChangeAt = performance.now()
    if (notify) {
      for (const backend of ['codex', 'harness']) client.emit({ type: 'catalog/changed', backend })
    }
  }
}

export async function verifyBackgroundSync(browser, prepare, modes = [false, true]) {
  for (const passive of modes) {
    const { ctx, page, root } = await prepare(browser, true, 'ready', false, installDelayedHistory, passive)
    try {
      const ids = ['codex:other', 's-3']
      const row = id => root + ' [data-session-id="' + id + '"]'
      const waitCached = version => page.waitForFunction((ids, version) => ids.every(id =>
        Object.keys(localStorage).some(key => key.startsWith('remote.history.v1:') &&
          localStorage.getItem(key).includes('Remote reply ' + id + ' v' + version))), {}, ids, version)
      if (passive) {
        await waitCached(1)
        assert.deepEqual(await page.evaluate(ids => ids.map(id => window.previewModes[id]), ids),
          [{ indexedOnly: true }, null], 'only passive Codex previews should require the bounded index')
      }
      // Deliver the change just after a regular poll on every build. This fixes
      // the phase of the polling clock in the comparison instead of depending on login speed.
      await page.waitForFunction(() => ['codex', 'harness'].every(backend => {
        const times = window.syncInitialCatalog[backend]
        return times && times.last - times.first > 4000
      }))
      await page.evaluate(() => window.finishRemoteTurn())
      await page.waitForFunction(() => Object.keys(window.syncDiscoveryMs).length >= 2)
      const discovery = await page.evaluate(() => window.syncDiscoveryMs)
      console.log('  change to catalog read (ms):', discovery)
      if (passive) {
        assert.ok(discovery.codex < 3000 && discovery.harness < 3000, 'an invalidation refreshes both catalogs before the 5s poll')
        await waitCached(2)
        const unread = ' [role="img"][aria-label="会话有新动态，未读"]'
        for (const id of ids) await page.waitForSelector(row(id) + '[data-state="unread"]' + unread, { visible: true })
        const codex = root + ' .backend-section[aria-label="Codex"]'
        for (const selector of [codex + ' [data-workspace-id="other"]', codex + ' .backend-section-toggle']) {
          await page.click(selector)
          await page.waitForSelector(selector + '[aria-expanded="false"]' + unread, { visible: true })
          await page.click(selector)
        }
        // A host without push invalidation still converges through catalog polling.
        await page.evaluate(() => window.finishRemoteTurn(false))
        await waitCached(3)
        assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key =>
          key.startsWith('remote.history.v1:') && localStorage.getItem(key).includes('stale-question'))), false)
      }
      assert.deepEqual(await page.evaluate(() => window.syncOpened), [], 'background reads do not subscribe to any chat')
      for (const id of ids) {
        const selector = row(id)
        const version = passive ? 3 : 2
        await page.evaluate((selector, id, version) => {
          document.querySelector(selector).addEventListener('click', () => {
            const start = performance.now()
            window.syncFirstFrame = new Promise(resolve => {
              const frame = () => {
                const reply = document.querySelector('[data-message-id="reply-' + id + '"]')
                if (reply?.getBoundingClientRect().height && reply.textContent.includes(' v' + version)) resolve(performance.now() - start)
                else requestAnimationFrame(frame)
              }
              requestAnimationFrame(frame)
            })
          }, { once: true, capture: true })
        }, selector, id, version)
        await page.click(selector)
        const status = '[data-testid="session-sync-status"]'
        if (passive) await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('同步中'), {}, status)
        await page.waitForFunction((id, version) =>
          document.querySelector('[data-message-id="reply-' + id + '"]')?.textContent.includes(' v' + version), {}, id, version)
        const elapsed = Math.round(await page.evaluate(() => window.syncFirstFrame))
        console.log(`  ${id} ${passive ? 'prefetched' : 'cold'}, click to first frame: ${elapsed}ms (400ms simulated read)`)
        assert.ok(passive ? elapsed < 400 : elapsed >= 400, 'only prefetched text renders before the history read completes')
        if (passive) await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('已同步'), {}, status)
        await page.click('[data-testid="back-button"]')
        await page.waitForSelector(root, { visible: true })
      }
      assert.deepEqual(await page.evaluate(() => window.syncOpened), ids)
    } finally { await ctx.close() }
  }
}

export async function verifyColdCodexPreview(browser, prepare) {
  const { ctx, page, root } = await prepare(browser, true, 'ready', false, () => {
    // Disable background reads so this chat has no warm cache at click time.
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    const client = window.__dshClient
    client.previewHistory = (_id, _signal, options) => new Promise(resolve => {
      window.foregroundPreview = options ?? null
      window.releaseTail = () => resolve([
        { id: 'cold-tail', role: 'assistant', text: 'Recent text', turn: 1, assistantPhase: 'final_answer',
          codexAsyncQuestions: [{ id: 'stale', title: 'Preview-only question', options: ['stale option'] }] },
        { id: 'permission', role: 'notice', text: 'Stale permission', noticeKind: 'claude-permission',
          claudePermission: { handle: 'expired', canAllow: true } },
      ])
    })
    client.history = () => new Promise(resolve => {
      window.releaseTranscript = () => resolve([{ id: 'cold-full', role: 'assistant', text: 'Current verified turn',
        turn: 2, assistantPhase: 'final_answer' }])
    })
  })
  try {
    assert.equal(await page.evaluate(() => typeof window.releaseTail), 'undefined')
    await page.click(root + ' [data-session-id="codex:other"]')
    // The complete read must already be in flight even though the tail is still blocked.
    await page.waitForFunction(() => window.releaseTail && window.releaseTranscript)
    assert.equal(await page.evaluate(() => window.foregroundPreview), null, 'a user-initiated read still works without an index')
    await page.evaluate(() => window.releaseTail())
    const tail = '[data-message-id="cold-tail"]'
    await page.waitForSelector(tail, { visible: true })
    assert.equal(await page.$eval(tail, el => el.textContent), 'Recent text')
    assert.equal(await page.$('[aria-label="Claude 权限请求"]'), null)
    const status = '[data-testid="session-sync-status"]'
    assert.match(await page.$eval(status, el => el.textContent), /同步中/)
    await page.evaluate(() => window.releaseTranscript())
    await page.waitForSelector('[data-message-id="cold-full"]', { visible: true })
    assert.equal(await page.$(tail), null, 'verified history replaces the provisional text')
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('已同步'), {}, status)
  } finally { await ctx.close() }
}

export async function verifyCatalogStatus(browser, prepare, mobile) {
  const { ctx, page, root } = await prepare(browser, mobile)
  const status = label => page.waitForSelector(root + ' [aria-label="会话列表' + label + '"]', { visible: true })
  try {
    if (mobile) await page.setViewport({ width: 320, height: 680, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
    await status('已同步')
    await page.evaluate(() => {
      const client = window.__dshClient
      const list = client.listBackendCatalog.bind(client)
      let hold = true
      client.listBackendCatalog = async backend => {
        if (hold && backend === 'harness') {
          hold = false
          await new Promise(resolve => { window.releaseCatalog = resolve })
        }
        return list(backend)
      }
      client.emit({ type: 'catalog/changed', backend: 'harness' })
    })
    await status('同步中')
    await page.evaluate(() => {
      window.failNativeRead = true
      window.releaseCatalog()
    })
    await status('DSH 等待重试')
    const button = root + ' [aria-label="调整来源顺序"]'
    assert.ok(await page.$eval(button, el => {
      const rect = el.getBoundingClientRect()
      const status = el.parentElement.querySelector('.session-sync-label').getBoundingClientRect()
      return rect.left >= 0 && rect.right <= innerWidth && (rect.right <= status.left || status.right <= rect.left) &&
        el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))
    }), 'the sync label leaves the sort button visible and its center clickable')
    if (mobile) await page.tap(button)
    else await page.click(button)
    await page.waitForSelector(root + ' [aria-label="会话来源顺序"]', { visible: true })
    await page.click(root + ' [aria-label="完成排序"]')
    await page.evaluate(() => {
      window.failNativeRead = false
      window.__dshClient.emit({ type: 'catalog/changed', backend: 'harness' })
    })
    await status('已同步')
    await page.evaluate(() => {
      const client = window.__dshClient
      const connect = client.connect.bind(client)
      const hold = new Promise(resolve => { window.restoreConnection = resolve })
      client.connect = async host => { await hold; return connect(host) }
      return client.disconnect()
    })
    await status('等待连接')
    await page.evaluate(() => window.restoreConnection())
    await status('已同步')
  } finally { await ctx.close() }
}
