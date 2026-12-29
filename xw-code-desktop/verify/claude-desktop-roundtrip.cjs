// Opt-in macOS integration check, run after preparing the desktop resources.
// Uses a synthetic Code index, an isolated real CLI and the local model stub.
// Does not start Claude Desktop or access a signed-in Claude account.
// --desktop-only checks both a focus refresh and a cold restart of XW's main window.
// Add --with-harness to exercise the installed DSH runtime in the same isolated home.
const assert = require('node:assert/strict')
const { randomBytes, randomUUID } = require('node:crypto')
const { execFile, spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const { createServer } = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { promisify } = require('node:util')
const { join } = path
const questions = [
  '把发布检查分为哪两步？', '第二步要检查什么？', '补一条回滚检查。',
  '回滚后还要检查什么？', '最后再核对第一步。',
]
const answers = [
  '先构建安装包，再验证升级。', '确认版本号、原有项目和账号都保留。', '升级失败时，确认可以恢复旧版本。',
  '检查原项目和账号能否继续使用。', '第一步是构建安装包。',
]
const account = 'desktop-test@example.invalid'
const otherQuestion = '这是同名的另一条会话，保持原样。'
const otherAnswer = '已记录，暂不更改。'
const writerNotice = '消息未发送，草稿已保留。请先在 Claude 确认任务和审批已结束。'

async function fixture() {
  assert.equal(process.platform, 'darwin')
  const binary = require('../src/claude-runtime.cjs').resolveClaudeExecutable()
  assert.ok(binary && path.isAbsolute(binary), 'This check requires an installed Claude Code CLI')
  // A fixed test port can exit normally. Only --preview-port holds the window for inspection.
  const portArg = process.argv.find(arg => /^--(?:preview-)?port=/.test(arg))
  const preview = portArg?.startsWith('--preview-port=') ?? false
  const desktopOnly = process.argv.includes('--desktop-only')
  const withHarness = process.argv.includes('--with-harness')
  const approvalChecks = process.argv.includes('--stress-approvals') ? 20 : 1
  assert.ok(!withHarness || desktopOnly, '--with-harness requires --desktop-only')
  assert.ok(!desktopOnly || approvalChecks === 1, '--stress-approvals requires the mobile Web view')
  const probe = createServer()
  await once(probe.listen(Number(portArg?.split('=')[1] ?? 0), '127.0.0.1'), 'listening')
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  const home = await fs.mkdtemp('/private/tmp/xw-code-test-')
  const profile = join(home, 'xw')
  const project = join(home, '示例项目')
  const cli = join(home, '.local', 'bin', 'claude')
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: home, PATH: join(home, '.local', 'bin') + ':/usr/bin:/bin', LANG: 'en_US.UTF-8',
    CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    ANTHROPIC_API_KEY: 'local-fixture-only', CODEX_HOME: join(home, '.codex'), DSH_HOME: join(home, '.dsh'),
    DSH_HOST_CWD: home, DSH_HOST_CODEX: '0', DSH_HOST_FORCE_RELAY: '1', DSH_DESKTOP_USER_DATA: profile,
    DSH_DESKTOP_NO_STUB_FALLBACK: '1', CLAUDE_CODE_EXECUTABLE: cli,
  }
  const { createDshModel } = await import('./plugin-chat.mjs')
  const turns = []
  const model = createDshModel(undefined, messages => {
    const prompts = messages.filter(row => row.role === 'user').map(row => JSON.stringify(row.content))
    if (prompts.at(-1)?.includes(otherQuestion)) return otherAnswer
    const round = questions.findLastIndex(q => prompts.at(-1)?.includes(q))
    if (round >= 0) turns.push({ prompts, replies: messages.filter(row => row.role === 'assistant').map(row => JSON.stringify(row.content)) })
    return answers[round] || 'test'
  })
  try {
    await Promise.all([profile, project, path.dirname(cli)].map(dir => fs.mkdir(dir, { recursive: true })))
    await once(model.listen(0, '127.0.0.1'), 'listening')
    env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + model.address().port
    const run = promisify(execFile)
    const options = { env, cwd: project, timeout: 30000 }
    const help = (await run(binary, ['--help'], options)).stdout
    assert.match(help, /^\s*--bare\s/m)
    const version = (await run(binary, ['--version'], options)).stdout.trim()
    // The test wrapper adds only --bare for credential isolation. The Host
    // still selects the command, flags, stdin, cwd and native session ID.
    const executable = "'" + binary.replaceAll("'", "'\\''") + "'"
    await fs.writeFile(cli, `#!/bin/sh\nexec ${executable} --bare "$@"\n`, { mode: 0o700 })
    const id = randomUUID(), otherId = desktopOnly ? randomUUID() : undefined
    const native = async (sessionId, resume, question, answer) => {
      const { stdout } = await run(cli, ['--print', '--output-format', 'json', resume ? '--resume' : '--session-id', sessionId,
        '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--permission-prompts', 'none', question], options)
      const result = JSON.parse(stdout)
      assert.equal(result.session_id, sessionId)
      assert.equal(result.result, answer)
    }
    const dir = join(home, 'Library', 'Application Support', 'Claude-3p', 'claude-code-sessions', randomUUID(), randomUUID())
    await fs.mkdir(dir, { recursive: true })
    async function seed(sessionId, question, answer) {
      await native(sessionId, false, question, answer)
      const alias = 'local_' + randomUUID()
      await fs.writeFile(join(dir, alias + '.json'), JSON.stringify({ sessionId: alias, cliSessionId: sessionId, cwd: project,
        title: '发布前检查', isArchived: false }))
    }
    await seed(id, questions[0], answers[0])
    if (otherId) await seed(otherId, otherQuestion, otherAnswer)
    const { claudeTranscriptVersion } = require('../src/claude-native-session.cjs')
    const otherVersion = otherId && await claudeTranscriptVersion(otherId, project, { env })
    if (otherId) assert.ok(otherVersion)
    const write = (file, value) => fs.writeFile(join(profile, file), JSON.stringify(value), { mode: 0o600 })
    await write('credentials.json', { account, password: randomBytes(24).toString('hex'), configured: true })
    // This suite exercises the manual confirmation and revocation flow.
    // Start the isolated loopback profile with a persisted opt-out.
    require('../src/claude-desktop-consent.cjs').desktopConsent(join(profile, 'host'), { account }, null, '127.0.0.1').save('')
    if (preview) console.log('Temporary loopback fixture:', home)
    await write('network.json', { enabled: false, address: '', port })
    await write('resume.json', { destination: 'local', running: true })
    console.log('PASS', version, 'created the isolated original session with a separate synthetic Desktop ID')
    async function continueNative(round) {
      assert.equal(turns.length, round - 1, 'Unexpected request before the independent CLI turn')
      await native(id, true, questions[round - 1], answers[round - 1])
      assert.equal(turns.length, round)
      for (const [i, turn] of turns.entries()) {
        assert.equal(turn.prompts.length, i + 1)
        assert.equal(turn.replies.length, i)
        assert.ok(turn.prompts.every((p, j) => p.includes(questions[j]) && !p.includes(otherQuestion)))
        assert.ok(turn.replies.every((p, j) => p.includes(answers[j])))
      }
      console.log(`PASS ${round} requests retained the original UUID and ordered context without a duplicate`)
    }
    let child, stopping = false, forceExit
    const shutdown = () => {
      if (stopping) return
      stopping = true
      if (!child) return
      const current = child
      if (current.connected) current.send({ stop: true }, () => {})
      forceExit = setTimeout(() => current.kill('SIGKILL'), 10000)
      forceExit.unref()
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
    async function start(previous) {
      assert.ok(!stopping)
      child = spawn(require('electron'), [__filename, '--preview', '--xw-memory-offscreen'], {
        env, cwd: home, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      })
      let failure, passed
      const deadline = setTimeout(() => {
        if (!passed) failure ??= new Error('Timed out waiting for the isolated Electron check')
        shutdown()
      }, preview ? 900000 : 120000)
      const closed = once(child, 'close')
      child.on('message', async message => {
        if (message.log) console.log(message.log)
        if (message.error) {
          console.error(message.error)
          failure ??= new Error('The isolated Electron check failed')
          shutdown()
        }
        if (message.continueNative) {
          try {
            await continueNative(3)
            if (child.connected) child.send({ resumed: true })
          } catch (error) { failure = error; shutdown() }
        }
        if (message.passed) passed = message
      })
      child.send({ id, otherId, port, preview, previous, withHarness, approvalChecks })
      const [code] = await closed.finally(() => {
        clearTimeout(deadline)
        clearTimeout(forceExit)
      })
      if (failure) throw failure
      assert.ok(passed && code === 0, 'The isolated Electron check did not finish successfully')
      return passed
    }
    const first = await start()
    if (desktopOnly) {
      assert.ok(first.hostDeviceId && !stopping)
      assert.equal(JSON.parse(await fs.readFile(join(profile, 'desktop-status.json'), 'utf8')).phase, 'stopped')
      console.log('PASS XW desktop, Host and Relay shut down before the independent CLI turn')
      await continueNative(5)
      await start(first)
      assert.equal(turns.length, 5, 'Restarting must not resubmit any prompt')
      assert.equal(await claudeTranscriptVersion(otherId, project, { env }), otherVersion)
      console.log('PASS the second same-title session in the same project was never written')
    } else {
      assert.equal(turns.length, 3, 'Returning to the phone or revoking access must not resubmit any prompt')
    }
  } finally {
    model.close()
    model.closeAllConnections()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function desktop() {
  const { app, BrowserWindow, dialog, webContents } = require('electron')
  const home = os.homedir(), profile = join(home, 'xw')
  assert.match(home, /^\/private\/tmp\/xw-code-test-[\da-zA-Z]+$/)
  assert.equal(profile, process.env.DSH_DESKTOP_USER_DATA)
  assert.equal(process.env.CLAUDE_CONFIG_DIR, join(home, '.claude'))
  assert.ok(process.send && process.defaultApp)
  const log = text => process.send({ log: text })
  const [{ id, otherId, port, preview, previous, withHarness, approvalChecks }] = await once(process, 'message')
  const origin = 'http://127.0.0.1:' + port
  const credentials = JSON.parse(await fs.readFile(join(profile, 'credentials.json'), 'utf8'))
  assert.equal(credentials.account, account)
  const config = JSON.parse(await fs.readFile(join(profile, 'network.json'), 'utf8'))
  assert.equal(config.enabled, false)
  assert.equal(config.port, port)
  app.setPath('appData', home)
  os.hostname = () => '测试电脑'
  assert.equal(process.env.DSH_HOME, join(home, '.dsh'))
  if (!withHarness) require('../src/dsh-runtime.cjs').probeDshRuntime = async () => undefined
  const resumed = Promise.withResolvers()
  process.on('disconnect', () => app.quit())
  process.on('message', message => {
    if (message.stop) app.quit()
    if (message.resumed) resumed.resolve()
  })
  // A failing assertion can leave an unsent test draft in the offscreen
  // window. Allow only the fixture's quit prompt so normal cleanup can run.
  dialog.showMessageBoxSync = (_, options) => {
    assert.equal(options.message, '退出 XW Code并放弃未发送的草稿？')
    assert.deepEqual(options.buttons, ['保留草稿', '放弃草稿'])
    assert.equal(options.cancelId, 0)
    if (process.connected) log('Closing the isolated test window with an unsent fixture draft')
    return 1
  }
  let confirmations = 0
  dialog.showMessageBox = async (_, options) => {
    assert.match(options.message, /本机 Claude 桌面端的 Code 项目/)
    assert.ok(options.detail.includes(account) && options.detail.includes(origin))
    assert.equal(options.defaultId, 0)
    assert.equal(options.cancelId, 0)
    return { response: confirmations++ === 0 ? 0 : 1 }
  }
  require('../main.js')
  await app.whenReady()
  const wait = async (label, check) => {
    const until = Date.now() + 35000
    while (Date.now() < until) {
      const value = await check()
      if (value) return value
      await sleep(120)
    }
    const state = await Promise.all(webContents.getAllWebContents().map(c => c.executeJavaScript(`({
      view: location.pathname.split('/').pop(), state: window.__dshClient?.getState?.(),
      switch: document.querySelector('#claude-desktop-status')?.textContent,
      hidden: document.hidden, sendDisabled: document.querySelector('[data-testid=composer-send]')?.disabled,
      keptDraft: document.querySelector('[data-testid=composer-input]')?.value === ${JSON.stringify(questions[1])},
      warnings: Array.from(document.querySelectorAll('[role=alert], [data-testid=history-preview-status], .composer-hint.warn'), el => el.innerText.slice(0, 140)).filter(Boolean),
      visible: Array.from(document.querySelectorAll('[data-testid]')).filter(e => e.checkVisibility()).map(e => e.dataset.testid).slice(-20)
    })`).catch(() => null)))
    throw new Error('Timed out waiting for ' + label + ' ' + JSON.stringify(state))
  }
  const status = async () => JSON.parse(await fs.readFile(join(profile, 'desktop-status.json'), 'utf8'))
  const ready = await wait('the real embedded Host', async () => {
    const data = await status().catch(() => null)
    if (data?.hostStatus === 'error' || data?.phase === 'error') throw new Error('Embedded startup failed: ' + data.lastError)
    if (data?.phase === 'ready' && data.hostStatus === 'ready') return data
  })
  assert.equal(ready.hostMode, 'real')
  assert.equal(ready.url, origin)
  assert.equal(ready.hostHealth.harness, withHarness, 'Expected the selected Host runtime without fallback')
  const setup = '[data-testid=claude-desktop-setup]'
  const manage = '[data-testid=host-claude-desktop]'
  const contents = () => webContents.getAllWebContents()
  const workspace = await wait('local workspace', () => contents().find(c => c.getURL() === origin + '/' && !c.isLoading()))
  const element = selector => `document.querySelector(${JSON.stringify(selector)})`
  const draft = '[data-testid=composer-input]', send = '[data-testid=composer-send]:enabled'
  if (previous) {
    assert.equal(ready.hostDeviceId, previous.hostDeviceId)
    assert.notEqual(process.pid, previous.pid)
    assert.notEqual(ready.hostPid, previous.hostPid)
    assert.notEqual(ready.serverPid, previous.serverPid)
    assert.equal(ready.hostHealth.acp.claudeDesktopMode, 'text')
    return checkWorkspace()
  }
  assert.ok(!ready.hostHealth.acp.availableBackends.includes('claude'))
  if (otherId) {
    const { web, visible, click, enter, has } = controls(workspace)
    await wait('connected before consent', () => web(`window.__dshClient?.getState() === 'connected' &&
      window.__dshClient.hostRuntimeCapabilities()?.claudeDesktop === 'unsupported'`))
    if (await visible('[data-testid=sidebar-toggle][aria-expanded=false]')) await click('[data-testid=sidebar-toggle]')
    await wait('settled sidebar', () => has(withHarness ? '暂无会话' : '暂无可用的会话服务'))
    if (withHarness) await wait('DSH synchronized', () => has('已同步'))
    await wait('Claude Desktop setup in the connected sidebar', () => visible(setup))
    assert.ok(await web(`(() => {
      const button = ${element(setup)}
      button.focus()
      return document.activeElement === button && button.scrollWidth <= button.clientWidth &&
        button.getBoundingClientRect().right <= button.closest('aside').getBoundingClientRect().right
    })()`), 'the local setup shortcut must fit and accept keyboard focus')
    assert.match(await web(element(setup) + '.textContent'), /Claude 桌面端.*未启用/)
    assert.ok(!await has('发布前检查'))
    if (withHarness) {
      await click('[data-testid=theme-toggle]')
      await wait('light appearance', () => web(`document.documentElement.dataset.theme === 'light'`))
    }
    await capture(workspace, 'desktop-before-consent')
    await click('[data-testid=computer-switch]')
    await click('[data-testid=host-settings]')
    await wait('local desktop management', () => visible(manage))
    assert.match(await web(element(manage) + '.textContent'), /Claude 桌面端.*未启用.*管理/)
    assert.ok(await web(`(() => {
      const button = ${element(manage)}
      const panel = button.closest('[data-testid=host-details]')
      button.focus()
      return document.activeElement === button && button.scrollWidth <= button.clientWidth &&
        button.getBoundingClientRect().right <= panel.getBoundingClientRect().right
    })()`))
    await capture(workspace, 'desktop-host-before')
    for (const show of [false, true]) {
      await click('[data-testid=host-details-settings]')
      await wait('separate sharing and visibility controls', () => visible(manage))
      assert.ok(await has('在侧栏显示'))
      await click('.host-preferences [data-source=claude]')
      await click('.host-preferences [type=submit]')
      await wait('updated source preference', async () => Boolean(await visible(setup)) === show && await visible(manage))
      assert.match(await web(element(manage) + '.textContent'), /未启用/)
    }
    await click('[data-testid=host-details-back]')
    await click('[data-testid=computer-switch]')
    await wait('return from computer preferences', async () => !await visible('[data-testid=host-picker]'))
    assert.equal(confirmations, 0)
    log('PASS hidden Claude source hides the setup shortcut and restoring it does not grant access')
    const search = '[data-testid=sidebar] [data-testid=session-search]'
    await enter(search, '其他项目')
    await wait('unrelated search hides setup', async () => !await visible(setup))
    await click('[data-testid=sidebar] [aria-label="清空搜索"]')
    await enter(search, '桌面端')
    await click(setup)
    assert.equal(confirmations, 0)
    log('PASS disabled Claude is discoverable from the sidebar and search, without granting access')
  } else await workspace.executeJavaScript("window.desktopSettings.open('hosts')")
  const hostSettings = () => wait('host settings', () => contents().find(c => c.getURL().endsWith('/server-manager.html') && !c.isLoading()))
  let settings = await hostSettings()
  const manager = code => settings.executeJavaScript(code)
  const switchReady = text => manager(`document.querySelector('#toggle-claude-desktop:enabled')?.checkVisibility() && document.querySelector('#claude-desktop-status').textContent === ${JSON.stringify(text)}`)
  const toggle = () => manager(`document.querySelector('#toggle-claude-desktop').click()`)
  const detail = () => manager(`document.querySelector('#claude-desktop-detail').textContent`)
  await wait('disabled switch', () => switchReady('未启用'))
  assert.match(await detail(), /启用后.*本地 Code/)
  assert.ok(!await manager(`document.body.innerText.includes('发布前检查')`))
  await toggle()
  await wait('cancelled consent', () => confirmations === 1 && switchReady('未启用'))
  assert.equal((await status()).hostPid, ready.hostPid)
  log('PASS opt-in starts off, cancelling the test dialog leaves the original Host running')
  if (otherId) {
    const { web, click, visible } = controls(workspace)
    const inDetail = () => manager(`document.querySelector('#managed-host-detail #toggle-claude-desktop')?.checkVisibility()`)
    const inList = () => manager(`document.querySelector('#managed-host-overview #toggle-claude-desktop')?.checkVisibility()`)
    assert.ok(await inDetail())
    await manager(`document.querySelector('#host-back').click()`)
    await wait('overview and focus after inline back', async () => await inList() &&
      await manager(`document.activeElement.dataset.hostDetails === ${JSON.stringify(ready.hostDeviceId)}`))
    await click('[data-testid=desktop-forward]:enabled')
    await wait('toolbar forward to this computer', inDetail)
    await click('[data-testid=desktop-back]:enabled')
    await wait('toolbar back to overview', inList)
    await manager(`document.querySelector('[data-host-details]').click()`)
    await wait('local details from computer list', inDetail)
    await web('window.desktopSettings.close()')
    await wait('closed settings', () => web(`!document.querySelector('[data-settings-visible]')`))
    await click('[data-testid=computer-switch]')
    await click('[data-testid=host-settings]')
    await click(manage)
    settings = await hostSettings()
    await wait('disabled switch on the selected computer', async () => await inDetail() && await switchReady('未启用'))
    assert.equal(confirmations, 1)
    assert.ok(await visible('[data-testid=host-details]') || await web(`!!document.querySelector('[data-settings-visible]')`))
    await capture(settings, 'desktop-host-settings')
    log('PASS both shortcuts lead to this computer, with Back, Forward and no implicit consent')
  }
  async function changeMode(mode) {
    const before = await status()
    const label = { read: '仅查看', text: '可文字续聊', off: '未启用' }[mode]
    await toggle()
    await wait(label, () => switchReady(label))
    const after = await status()
    assert.equal(after.hostHealth.acp.claudeDesktopMode, mode === 'off' ? undefined : mode)
    assert.equal(after.hostHealth.acp.availableBackends.includes('claude'), mode !== 'off')
    assert.equal(after.hostHealth.harness, withHarness)
    assert.equal(after.hostDeviceId, ready.hostDeviceId)
    assert.notEqual(after.hostPid, before.hostPid)
    assert.equal(after.serverPid, ready.serverPid)
    log(`PASS desktop settings switched to ${mode} with the same Host identity and Relay`)
  }
  async function capture(contents, name) {
    if (!preview) return
    // Dismiss transient notices with the UI so they don't cover the saved draft.
    const { visible, web } = controls(contents)
    for (const selector of ['[aria-label="关闭安装提示"]', '[data-testid=composer-toast] [aria-label="关闭提示"]']) {
      if (await visible(selector)) await web(element(selector) + '?.click()')
    }
    // The settings view has its own compositor in the offscreen test window.
    let image
    if (contents.isOffscreen()) {
      // Invalidate can replay the previous backing surface before a DOM update
      // reaches the compositor. Let the first paint finish before capturing.
      for (let i = 0; i < 2; i++) {
        await sleep(120)
        const painted = once(contents, 'paint', { signal: AbortSignal.timeout(5000) })
        contents.invalidate()
        image = (await painted)[2]
      }
    } else {
      await contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
      image = await contents.capturePage()
    }
    assert.ok(!image.isEmpty(), name)
    await fs.writeFile(join(home, name + '.png'), image.toPNG(), { mode: 0o600 })
    log(`Captured ${name}`)
  }
  function controls(view) {
    const web = code => view.executeJavaScript(code, true)
    const visible = selector => web(element(selector) + '?.checkVisibility()')
    const click = async selector => {
      await wait(selector, () => visible(selector))
      await web(element(selector) + '.click()')
    }
    const enter = async (selector, value) => {
      await wait(selector, () => visible(selector))
      await web(element(selector) + '.focus()')
      await view.insertText(value)
    }
    const has = text => web(`document.body.innerText.includes(${JSON.stringify(text)})`)
    return { web, visible, click, enter, has }
  }
  async function checkDownload(view, rounds) {
    const { click, visible } = controls(view)
    await click('[data-testid=composer-plus]')
    const command = '[data-testid=command-export]'
    await wait('export command', () => visible(command))
    if (view !== workspace) {
      for (const key of ['new-session-action', 'attach-image', 'menu-permission', 'menu-model']) {
        assert.ok(!await visible(`[data-testid=${key}]`), key)
      }
    }
    // Accept only this view's local Markdown export. Bypass the system Downloads folder.
    const target = join(home, `export-${rounds}.md`)
    const finished = new Promise((resolve, reject) => {
      view.session.once('will-download', (event, item, sender) => {
        if (sender !== view || !item.getURL().startsWith(`blob:${origin}/`) || !item.getFilename().endsWith('.md')) {
          event.preventDefault()
          return reject(new Error('Unexpected fixture download'))
        }
        item.setSavePath(target)
        item.once('done', (_, state) => resolve(state))
      })
    })
    const [state] = await Promise.all([finished, click(command)])
    assert.equal(state, 'completed')
    const lines = (await fs.readFile(target, 'utf8')).split('\n')
    assert.equal(lines[3], '- 会话 ID：claude:' + id)
    assert.equal(lines[4], '- 主机：测试电脑（darwin）')
    assert.ok(lines[5].endsWith(`（${join(home, '示例项目')}）`))
    assert.equal(lines[6], '- 桌面关联：Claude Desktop · Code')
    const expected = questions.slice(0, rounds).map((q, i) => `## 用户\n\n${q}\n\n## 助手\n\n${answers[i]}`)
    assert.equal(lines.slice(8).join('\n'), expected.join('\n\n') + '\n')
    log(`PASS ${view === workspace ? 'desktop' : 'mobile'} Markdown download includes the Desktop association, UUID, project and ${rounds} ordered turn(s)`)
  }
  // Add another synthetic Code window after discovery. Only this test's
  // isolated profile is written. No CLI process marker accompanies it.
  async function extraWindow() {
    const folder = join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions', randomUUID(), randomUUID())
    const alias = 'local_' + randomUUID()
    await fs.mkdir(folder, { recursive: true })
    return state => fs.writeFile(join(folder, alias + '.json'), JSON.stringify({
      recordKind: 'ccd', sessionId: alias, cliSessionId: id, cwd: join(home, '示例项目'), ...state,
    }))
  }
  async function checkRewind(view, windowState) {
    const { web, visible, click, has } = controls(view)
    const { claudeTranscript } = require('../src/claude-native-session.cjs')
    const original = await claudeTranscript(id, join(home, '示例项目'), { home }, true)
    const forkPoint = original.rows.find(row => row.type === 'user')?.uuid
    assert.ok(forkPoint)
    await windowState({ pendingRewind: { cliSessionId: id, forkPoint, at: Date.now() } })
    await click(send)
    const retry = '[data-testid=history-preview-status] button'
    await wait('rejected send during rewind', async () => await visible(retry) || await has('无法核对原生会话'))
    assert.deepEqual({ oldAnswer: await has(answers[0]), canSend: !!await visible(send), canSync: !!await visible(retry) },
      { oldAnswer: false, canSend: false, canSync: true }, 'a rejected branch must not stay visible or writable')
    assert.equal(await web(element(draft) + '.value'), questions[1])
    assert.ok(await has('草稿已保留'))
    assert.ok(await web('document.documentElement.scrollWidth <= innerWidth'))
    await web(`window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))`)
    const cached = `Object.keys(localStorage).some(k => k.startsWith('remote.history.v1:') && k.includes('claude:${id}'))`
    assert.equal(await web(cached), false, 'pagehide cannot restore the discarded snapshot')
    await capture(view, view === workspace ? 'desktop-rewind' : 'mobile-rewind')
    // The Host must exclude this UUID until a new catalog scan confirms it.
    assert.equal(await web(`window.__dshClient.listBackendCatalog('claude').then(c => c.sessions.some(s => s.sessionId === 'claude:${id}'))`), false)
    await click(retry)
    await wait('still excluded while rewinding', async () => await visible(retry) && await has('无法核对原生会话'))
    assert.ok(!await has(answers[0]) && !await visible(send))
    assert.equal(await web(element(draft) + '.value'), questions[1], 'the draft stays visible while the UUID is excluded')
    assert.equal(await web(cached), false)
    await windowState({})
    await click(retry)
    await wait('verified history and draft after rewind', async () => await has(answers[0]) && await visible(send))
    assert.equal(await web(element(draft) + '.value'), questions[1])
    assert.equal(await web(`document.querySelectorAll('[data-testid=chat-message]').length`), 2)
    log('PASS a rewind removed stale history and blocked submission until a fresh read, preserving the draft')
  }
  async function checkWorkspace() {
    // Drive the existing main window, including the real desktop preload and IPC.
    assert.equal(BrowserWindow.getAllWindows().length, 1)
    assert.equal(BrowserWindow.getAllWindows()[0].webContents, workspace)
    const { web, visible, click, enter, has } = controls(workspace)
    await wait('reconnected main workspace', () => web(`window.__dshClient?.getState() === 'connected' &&
      !document.querySelector('[data-settings-visible]') && window.__dshClient.hostRuntimeCapabilities()?.claudeDesktopText === 'supported'`))
    assert.ok(await web(`window.desktopChrome?.platform === 'darwin' && innerWidth >= 960`))
    const desktopStatus = host => web(`window.desktopHandoff.claudeStatus(${JSON.stringify(host)})`)
    assert.equal((await desktopStatus('another-host')).available, false)
    const local = await desktopStatus(ready.hostDeviceId)
    log(`PASS XW main window IPC rejects a different Host; local Claude launch capability: ${local.available}`)
    if (await visible('[data-testid=sidebar-toggle][aria-expanded=false]')) await click('[data-testid=sidebar-toggle]')
    const search = '[data-testid=sidebar] [data-testid=session-search]'
    const rows = '[data-testid=sidebar] .wide-session [data-testid=session-item]'
    const item = uuid => rows + `[data-session-id="claude:${uuid}"]`
    await wait('both native IDs in desktop sidebar', async () => await visible(item(id)) && await visible(item(otherId)))
    assert.ok(!await visible(setup))
    if (!previous) {
      assert.ok(await visible(draft) && !await visible('[data-testid=chat-message]'))
      assert.ok(!await has('CONNECTION_FAILED') && !await visible('.composer-hint.warn'))
      await capture(workspace, 'desktop-reconnected')
      await click('[data-testid=computer-switch]')
      await click('[data-testid=host-settings]')
      await wait('management after sessions appear', () => visible(manage))
      assert.match(await web(element(manage) + '.textContent'), /Claude 桌面端.*已启用.*管理/)
      await capture(workspace, 'desktop-host-enabled')
      await click(manage)
      settings = await hostSettings()
      await wait('enabled local detail', async () => await switchReady('可文字续聊') && (await detail()).includes('已找到 2 条'))
      assert.equal(confirmations, 2)
      await web('window.desktopSettings.close()')
      await click('[data-testid=host-details-back]')
      await click('[data-testid=computer-switch]')
      await wait('return to connected sessions', async () => !await visible('[data-testid=host-picker]'))
      log('PASS reconnection left no composer warning and enabled management remains available with sessions')
    }
    if (await visible('[data-testid=sidebar] [aria-label="清空搜索"]')) await click('[data-testid=sidebar] [aria-label="清空搜索"]')
    await enter(search, '不匹配的项目')
    await wait('empty search result', async () => !await visible(item(id)) && !await visible(item(otherId)))
    await click('[data-testid=sidebar] [aria-label="清空搜索"]')
    await enter(search, '桌面端')
    await wait('desktop search', async () => await visible(item(id)) && await visible(item(otherId)))
    assert.equal(await web(`document.querySelectorAll(${JSON.stringify(rows)}).length`), 2)
    for (const uuid of [id, otherId]) {
      const button = element(item(uuid))
      assert.match(await web(button + '.textContent'), /发布前检查.*桌面端/)
      assert.equal(await web(button + '.dataset.hostId'), ready.hostDeviceId)
    }
    await click(item(otherId))
    await wait('the other conversation', () => has(otherAnswer))
    assert.ok(await has(otherQuestion) && !await has(answers[0]))
    await click(item(id))
    await wait('the selected conversation', async () => await has(answers[previous ? 4 : 0]) && await visible(draft + ':enabled'))
    assert.ok(!await has(otherAnswer) && !await has(otherQuestion))
    log('PASS desktop search and selection distinguish two same-title Claude sessions in one project')
    if (!previous) {
      await checkDownload(workspace, 1)
      const folder = join(process.env.CLAUDE_CONFIG_DIR, 'sessions')
      const marker = join(folder, `${process.pid}.json`)
      await fs.mkdir(folder, { recursive: true })
      await fs.writeFile(marker, JSON.stringify({ pid: process.pid, sessionId: id }), { flag: 'wx' })
      await enter(draft, questions[1])
      await click(send)
      await wait('desktop writer conflict', () => has(writerNotice))
      assert.equal(await web(element(draft) + '.value'), questions[1])
      await fs.rm(marker)
      const windowState = await extraWindow()
      await windowState({ turnOpenAt: Date.now() })
      await click(item(id))
      await wait('desktop draft after reopening', async () => !await has(writerNotice) && await visible(send))
      assert.equal(await web(element(draft) + '.value'), questions[1])
      await click(send)
      await wait('unfinished desktop turn without a process marker', () => has(writerNotice))
      assert.equal(await web(element(draft) + '.value'), questions[1])
      await checkTurns(1)
      await capture(workspace, 'desktop-unfinished')
      await checkRewind(workspace, windowState)
      await checkTurns(1)
      await click(send)
      await wait('XW desktop CLI response', () => has(answers[1]))
      log('PASS XW blocked both a live writer and a persisted open turn, preserving the draft until explicit retry')
    }
    async function checkTurns(rounds) {
      assert.ok(await visible(item(id) + '[aria-current=true]'))
      assert.equal(await web(`document.querySelectorAll(${JSON.stringify(rows)}).length`), 2)
      const expected = questions.slice(0, rounds).flatMap((question, i) => [question, answers[i]])
      const messages = await web(`Array.from(document.querySelectorAll('[data-testid=chat-message]'), el => el.innerText)`)
      assert.equal(messages.length, expected.length)
      expected.forEach((text, i) => assert.ok(messages[i].includes(text), 'Wrong message at ' + i))
    }
    const title = '[data-testid=chat-title]'
    const release = '[data-testid=native-continuation] button:enabled'
    async function checkHandoff() {
      await click(title)
      await wait('desktop handoff', () => visible(release))
      assert.equal(await web(element('.session-title-path') + '.textContent'), join(home, '示例项目'))
      assert.equal(await web(element('[data-testid=native-continuation] code') + '.textContent'), id)
      assert.equal(await web(element(release) + '.textContent'), '交还 Claude 输入')
      assert.ok(await web('document.documentElement.scrollWidth <= innerWidth'))
      if (!previous) {
        await click(release)
        await wait('desktop release confirmation', () => has('已交还输入'))
      }
    }
    const live = await status()
    await checkTurns(previous ? 5 : 2)
    await checkHandoff()
    if (!previous) {
      log('PASS desktop title confirms native ID and cwd; XW released input without importing the mapped session')
      await capture(workspace, 'desktop-released')
      await click(title)
      await enter(draft, questions[3])
      await wait('unsent desktop draft', () => visible(send))
      const started = await web('performance.timeOrigin')
      process.send({ continueNative: true })
      await resumed.promise
      // The offscreen test window cannot take macOS focus. Let Chromium focus
      // its original document without navigating, reselecting or reloading it.
      await checkTurns(2)
      workspace.debugger.attach('1.3')
      try {
        assert.equal(await web('document.hasFocus()'), false)
        await workspace.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
        await wait('foreground refresh of the selected desktop conversation', async () =>
          await web('document.hasFocus()') && await has(answers[2]) && await visible(send))
        await checkTurns(3)
        assert.equal(await web(element(draft) + '.value'), questions[3])
        assert.equal(await web('performance.timeOrigin'), started)
        assert.equal(BrowserWindow.getAllWindows()[0].webContents, workspace)
        const after = await status()
        assert.equal(after.hostDeviceId, live.hostDeviceId)
        assert.equal(after.hostPid, live.hostPid)
        assert.equal(after.serverPid, live.serverPid)
        log('PASS Chromium focus refreshed the same XW desktop window with the original Host, Relay and unsent draft')
        await capture(workspace, 'desktop-foreground')
        await checkDownload(workspace, 3)
        assert.equal(await web(element(draft) + '.value'), questions[3])
        await click(send)
        await wait('desktop reply after foreground refresh', () => has(answers[3]))
        await checkTurns(4)
        await checkHandoff()
      } finally {
        if (workspace.debugger.isAttached()) workspace.debugger.detach()
      }
    } else {
      assert.equal(confirmations, 0)
      log('PASS restarted XW desktop retained the Host and grant; all five turns displayed once, in order')
      await capture(workspace, 'desktop-restarted')
    }
    process.send({ passed: true, pid: process.pid, hostDeviceId: live.hostDeviceId, hostPid: live.hostPid, serverPid: live.serverPid })
    if (!preview || !previous) app.quit()
  }
  const row = `[data-testid=sessions-screen] [data-testid=session-item][data-session-id="claude:${id}"]`
  async function openPhone(mode) {
    // A fresh storage partition also rules out a previously cached history or catalog.
    const phone = new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true,
      webPreferences: { partition: 'phone-' + mode, backgroundThrottling: false, sandbox: true, contextIsolation: true } })
    const { web, visible, click, enter, has } = controls(phone.webContents)
    await phone.loadURL(origin)
    await enter('[data-testid=login-email]', account)
    await enter('[data-testid=login-password]', credentials.password)
    await click('[data-testid=login-submit]')
    await click(`[data-testid=host-item][data-host-id="${ready.hostDeviceId}"]`)
    await wait('connected phone', () => web(`window.__dshClient?.getState() === 'connected'`))
    const caps = await web('window.__dshClient.hostRuntimeCapabilities()')
    assert.equal(caps.claudeDesktop, mode === 'off' ? 'unsupported' : 'supported')
    assert.equal(caps.claudeInput, mode === 'text' ? 'supported' : 'unsupported')
    assert.equal(caps.claudeDesktopText, mode === 'text' ? 'supported' : 'unsupported')
    if (mode === 'off') {
      await wait('connected without agents', () => has('暂无可用的会话服务'))
      assert.ok(await web('window.__dshClient.agentBackends().then(rows => rows.length > 0 && rows.every(row => !row.available))'))
      assert.ok(!await visible(row))
      await capture(phone.webContents, 'disabled')
      phone.destroy()
      log('PASS a fresh phone has no Claude Desktop access after revocation')
      return
    }
    await wait('one Desktop row on phone', () => visible(row))
    assert.equal(await web(`document.querySelectorAll(${JSON.stringify(row)}).length`), 1)
    assert.match(await web(element(row) + '.textContent'), /桌面端/)
    await capture(phone.webContents, `list-${mode}`)
    await click('.sessions-new-btn')
    await click('[data-testid=choose-claude]')
    assert.ok(!await visible('dialog[open] form'))
    await click('dialog[open] button[aria-label="关闭"]')
    await click(row)
    await wait('original response', () => has(answers[0]))
    assert.ok(await has(questions[0]))
    assert.ok(!await visible('[data-testid=composer-model]'))
    if (mode === 'read') {
      await wait('read-only notice', () => has('当前只能查看'))
      for (const selector of [draft, send, '[data-testid=composer-plus]', '[data-testid=native-continuation] button']) {
        assert.equal(await web(element(selector) + ' === null'), true, selector)
      }
      await capture(phone.webContents, 'read-only')
      phone.destroy()
      log('PASS read-only phone shows original history without input, creation, model or tool controls')
      return
    }
    return { phone, web, visible, click, enter, has }
  }
  if (otherId) {
    // Temporarily hide only the fixture's synthetic index so the empty-state
    // diagnosis and a subsequent live refresh are both exercised in Electron.
    const indexes = join(home, 'Library', 'Application Support', 'Claude-3p', 'claude-code-sessions')
    const parked = indexes + '.fixture'
    const refresh = () => workspace.executeJavaScript(`window.dispatchEvent(new Event('focus'))`)
    const pendingWindow = await extraWindow()
    await fs.rename(indexes, parked)
    try {
      await changeMode('text')
      await wait('empty catalog explanation', async () => (await detail()).includes('未找到本机记录'))
      await capture(settings, 'desktop-empty')
      await workspace.executeJavaScript('window.desktopSettings.close()')
      const { web, visible, click } = controls(workspace)
      await wait('empty desktop sidebar after consent', async () => await visible(setup) &&
        (await web(element(setup) + '.textContent')).includes('暂无会话'))
      await wait('preserved picker shows enabled sharing, even with an empty catalog', async () => await visible(manage) &&
        (await web(element(manage) + '.textContent')).includes('已启用'))
      await click('[data-testid=host-details-back]')
      await click('[data-testid=computer-switch]')
      await wait('return to sidebar', async () => !await visible('[data-testid=host-picker]'))
      await click(setup)
      settings = await hostSettings()
      await wait('live result after returning to settings', async () => (await detail()).includes('未找到本机记录'))
      assert.equal(confirmations, 2, 'reopening settings must not prompt again')
      await pendingWindow({ importedFrom: 'terminal', stagedTranscriptPath: join(home, 'staged.jsonl') })
      await refresh()
      await wait('unconfirmed import explanation', async () => (await detail()).includes('导入或回退'))
      assert.match(await detail(), /Claude.*刷新会话列表/)
      assert.ok(await manager(`document.querySelector('#claude-desktop-detail').checkVisibility() &&
        document.documentElement.scrollWidth <= innerWidth`))
      for (const value of [home, id, 'staged.jsonl', '发布前检查']) assert.ok(!(await detail()).includes(value))
      await capture(settings, 'desktop-pending')
    } finally {
      await fs.rename(parked, indexes)
    }
    // A healthy index for the same ID cannot undo the pending import. Only
    // the unrelated session of the same name is available at this point.
    await refresh()
    await wait('only the other session is available', async () => (await detail()).includes('已找到 1 条本机 Code 会话'))
    await pendingWindow({ importedFrom: 'terminal', resumeConfirmed: true })
    await refresh()
    await wait('verified desktop catalog count', async () => (await detail()).includes('已找到 2 条本机 Code 会话'))
    assert.equal(confirmations, 2)
    log('PASS trusted settings explain a staged import, keep the other UUID, and recover after confirmation')
    assert.ok(!await manager(`document.querySelector('#claude-desktop').innerText.includes('发布前检查')`))
    assert.ok(await manager(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('#toggle-claude-desktop').getBoundingClientRect().right <= innerWidth`))
    log('PASS trusted settings show no local records, then two verified Code sessions on refresh')
    await capture(settings, 'desktop-settings')
    await workspace.executeJavaScript('window.desktopSettings.close()')
    return checkWorkspace()
  }
  // Exercise actual detection against a CLI with none of the required flags.
  const supported = process.env.CLAUDE_CODE_EXECUTABLE
  const oldCli = join(home, 'old-cli')
  await fs.writeFile(oldCli, '#!/bin/sh\n[ "$1" = "--help" ] || exit 1\n', { mode: 0o700 })
  process.env.CLAUDE_CODE_EXECUTABLE = oldCli
  await changeMode('read')
  await openPhone('read')
  await changeMode('off')
  await openPhone('off')
  process.env.CLAUDE_CODE_EXECUTABLE = supported
  await changeMode('text')
  await capture(settings, 'settings')
  const { phone, web, visible, click, enter, has } = await openPhone('text')
  await wait('text-only composer', () => visible(draft))
  assert.equal(await web(element(draft) + '.placeholder'), '给 Claude 发消息…')
  await checkDownload(phone.webContents, 1)
  log('PASS mobile client discovered one Desktop project and offered only text continuation')
  const marker = join(process.env.CLAUDE_CONFIG_DIR, 'sessions', `${process.pid}.json`)
  await fs.mkdir(path.dirname(marker), { recursive: true })
  await fs.writeFile(marker, JSON.stringify({ pid: process.pid, sessionId: id }))
  await enter(draft, questions[1])
  await click(send)
  await wait('writer refusal', () => has(writerNotice))
  assert.equal(await web(element(draft) + '.value'), questions[1])
  await fs.rm(marker)
  log('PASS a live writer blocked input and kept the mobile draft')
  await web('window.dispatchEvent(new Event("pageshow"))')
  await wait('reopened draft', async () => !await has(writerNotice) && await visible(send))
  // Each foreground refresh races a fresh window in the other profile against
  // reading the original conversation. Keep the same composer open throughout.
  for (let sample = 1; sample <= approvalChecks; sample++) {
    const windowState = await extraWindow()
    for (const [label, state] of [
      ['pending approval', { hasPendingPermission: true }],
      ['interrupted approval', { interruptedByQuitAt: Date.now(), interruptedAtPermissionsCard: true }],
    ]) {
      await windowState(state)
      await click(send)
      await wait(`late window refusal for ${label} (${sample})`, () => has(writerNotice))
      assert.equal(await web(element(draft) + '.value'), questions[1])
      await web('window.dispatchEvent(new Event("pageshow"))')
      await wait(`resumed draft after ${label} refusal (${sample})`, async () => !await has(writerNotice) && await visible(send))
      assert.equal(await web(element(draft) + '.value'), questions[1])
      const messages = await web(`Array.from(document.querySelectorAll('[data-testid=chat-message]'), el => el.innerText)`)
      assert.equal(messages.length, 2, `Only the original turn should remain after ${label}`)
      assert.ok(messages[0].includes(questions[0]) && messages[1].includes(answers[0]))
      assert.ok(!await visible('[data-testid=history-preview-status]'))
    }
    await windowState({})
    if (approvalChecks > 1) log(`PASS mobile approval recovery ${sample}/${approvalChecks}`)
  }
  await capture(phone.webContents, 'mobile-draft')
  log('PASS pending and interrupted approvals in additional synthetic windows each blocked the mobile draft without a CLI marker')
  await checkRewind(phone.webContents, await extraWindow())
  await click(send)
  await wait('CLI response', () => has(answers[1]))
  await click('[data-testid=chat-title]')
  const release = '[data-testid=native-continuation] button:enabled'
  await wait('handoff button', () => visible(release))
  assert.equal(await web(element('.session-title-path') + '.textContent'), join(home, '示例项目'))
  assert.equal(await web(element('[data-testid=native-continuation] code') + '.textContent'), id)
  assert.equal(await web(element(release) + '.textContent'), '交还 Claude 输入')
  await click(release)
  await wait('handoff confirmed', () => has('已交还输入'))
  log('PASS XW sent the second turn and released input without re-importing the session')
  process.send({ continueNative: true })
  await resumed.promise
  await web('window.dispatchEvent(new Event("pageshow"))')
  await wait('independent CLI turn after returning', () => has(answers[2]))
  const text = await web('document.body.innerText')
  assert.match(await web(element('[data-testid=chat-title]') + '.textContent'), /发布前检查/)
  let offset = -1
  for (const item of questions.slice(0, 3).flatMap((q, i) => [q, answers[i]])) {
    assert.ok(text.indexOf(item) > offset && text.indexOf(item) === text.lastIndexOf(item))
    offset = text.indexOf(item)
  }
  assert.ok(await web('document.documentElement.scrollWidth <= innerWidth'))
  log('PASS 390px Web view reopened all three turns in order with no duplicate')
  await capture(phone.webContents, 'handoff')
  if (await visible('[data-testid=native-continuation]')) await click('[data-testid=chat-title]')
  await wait('unobstructed mobile history', async () => !await visible('[data-testid=native-continuation]'))
  assert.equal(await web(`document.querySelectorAll('[data-testid=chat-message]').length`), 6)
  await capture(phone.webContents, 'mobile-history')
  await checkDownload(phone.webContents, 3)
  await changeMode('off')
  await wait('revocation on the existing phone', () => has('暂无可用的会话服务'))
  assert.equal(await web('window.__dshClient.hostRuntimeCapabilities()?.claudeDesktop'), 'unsupported')
  assert.ok(!await visible(row) && !await visible(draft) && !await has(answers[2]))
  log('PASS the existing phone reconnected after revocation without the old chat or composer')
  phone.destroy()
  if (preview) await changeMode('text')
  process.send({ passed: true })
  if (!preview) app.quit()
}

if (process.versions.electron) {
  desktop().catch(error => {
    // The parent reports the failure immediately and sends a single stop.
    if (process.connected) process.send({ error: error.stack || String(error) })
    else require('electron').app.quit()
  })
} else fixture().catch(error => { console.error(error.message); process.exitCode = 1 })
