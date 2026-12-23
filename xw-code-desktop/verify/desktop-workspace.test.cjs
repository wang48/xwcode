const assert = require('node:assert/strict')
const { test } = require('node:test')
const { EventEmitter } = require('node:events')
const { createRequire } = require('node:module')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const { serviceConfig } = require('../src/service-config.cjs')

const local = 'http://127.0.0.1:8080'
const remote = 'https://remote.example'
const noop = () => {}

// Register the real IPC and menu handlers without launching Electron, agents,
// or any listeners. Each test gets a new main process context and profile.
function fixture(t, origin = remote, modules = {}, platform = 'linux', switches = new Map()) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-workspace-'))
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }))
  const old = { account: 'test@example.invalid', password: 'original-password' }
  serviceConfig(profile).save({ enabled: false, port: 8080 }, old)
  const handlers = new Map()
  const ipcMain = Object.assign(new EventEmitter(), { handle: (name, handler) => handlers.set(name, handler) })
  const app = Object.assign(new EventEmitter(), {
    commandLine: { hasSwitch: key => switches.has(key), appendSwitch: (key, value) => switches.set(key, value) },
    getPath: () => profile, setPath: noop, setName: noop, setAppUserModelId: noop,
    requestSingleInstanceLock: () => true, whenReady: () => new Promise(noop), getVersion: () => '1.0.0',
  })
  const f = { profile, prompts: [], loads: [], opened: [], answer: 0, old }
  const electron = {
    app, ipcMain, dialog: { showMessageBoxSync(_win, options) {
      assert.equal(options.buttons[options.defaultId], '放弃草稿')
      assert.equal(options.buttons[options.cancelId], '保留草稿')
      f.prompts.push(options)
      return f.answer
    } },
    shell: { openPath: file => f.opened.push(file) },
    Menu: { buildFromTemplate: items => items, setApplicationMenu: noop },
    protocol: { handle: noop },
  }
  const url = origin === local ? local + '/' : remote + '/__dsh_console__/index.html'
  const win = {
    isDestroyed: () => false, isMinimized: () => false, show: noop, focus: noop, setMenu: noop,
    contentView: { removeChildView: noop },
    webContents: { mainFrame: { url }, isDestroyed: () => false, getURL: () => url, focus: noop, send: noop },
    loadURL: async target => { f.loads.push(target); f.draft = null },
  }
  const manager = { mainFrame: {}, isDestroyed: () => false, close: noop }
  const entry = require.resolve('../main.js')
  const fromMain = createRequire(entry)
  const context = vm.createContext({
    __dirname: path.dirname(entry), process: { env: { DSH_DESKTOP_USER_DATA: profile }, platform, argv: [], on: noop },
    require: name => {
      if (name === 'electron') return electron
      if (Object.hasOwn(modules, name)) return modules[name]
      // Each fixture runs main.js again. Do not attach production listeners
      // to the shared test runner's stdout.
      if (name === './src/desktop-logs.cjs') return { ...fromMain(name), diagnosticOutput: () => noop }
      if (name === './src/unread-badge.cjs') return { attachUnreadBadge: noop }
      return fromMain(name)
    },
    URL, URLSearchParams, win, manager, origin, local, AbortController, AbortSignal, setTimeout, clearTimeout, console,
  })
  const run = source => vm.runInContext(source, context)
  run(fs.readFileSync(entry, 'utf8'))
  run(`
    mainWindow = win
    manager.mainFrame.url = settingsUrl
    settingsView = { webContents: manager }
    managerConnection = origin
    managerOpenedFromLocal = origin === local
    credentials = loadOrCreateCredentials()
    serverProc = {pid: 101}
    webProc = {pid: 102}
    writeStatus({phase:'ready', url:local, serverPid:101, webPid:102})
    saveResume({destination: origin === local ? 'local' : origin, running:true})
    prepareWorkspace(win.webContents.getURL())
  `)
  f.select = section => ipcMain.emit('desktop:settings-section-changed', { sender: manager, senderFrame: manager.mainFrame }, section)
  f.invoke = (name, ...args) => handlers.get('desktop:' + name)({ sender: manager, senderFrame: manager.mainFrame }, ...args)
  f.invokeWorkspace = (name, ...args) => handlers.get('desktop:' + name)({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args)
  electron.dialog.showMessageBox = async (_, options) => { f.prompts.push(options); return { response: f.answer } }
  f.read = file => JSON.parse(fs.readFileSync(path.join(profile, file + '.json'), 'utf8'))
  f.pending = () => {
    f.draft = {text: '待发送', images: ['fixture.png']}
    ipcMain.emit('desktop:workspace-drafts', {sender: win.webContents, senderFrame: win.webContents.mainFrame}, true)
  }
  f.menu = label => run('settingsItems()').find(item => item.label === label).click()
  f.run = run
  f.context = context
  f.quit = () => app.emit('before-quit', {preventDefault: noop})
  return f
}

test('only an explicit add from the desktop home carries a one-time navigation hint', async t => {
  for (const [route, hint] of [['#connect', ''], ['#add-computer', '#add-computer']]) {
    const f = fixture(t)
    f.context.fetch = async () => ({ ok: true })
    f.context.route = route
    f.run(`settingsView = null
      win.webContents.mainFrame.url = homeUrl + route
      win.webContents.getURL = () => win.webContents.mainFrame.url
      prepareWorkspace(homeUrl)`)
    await f.invokeWorkspace('connect-login-server', remote)
    const workspace = remote + '/__dsh_console__/index.html'
    assert.equal(f.loads.at(-1), workspace + hint)
    assert.equal(f.run('clientUrl'), workspace)
    assert.equal(f.read('resume').destination, remote)
    assert.equal(f.run('publication'), null)
    assert.equal(f.prompts.length, 0)
  }
})

test('settings can reopen the current login, with distinct one-time add and use destinations', async t => {
  for (const [section, origin, hint] of [
    ['add-computer', remote, '#settings-add-computer'], ['use-computer', remote, '#settings-use-computer'],
    ['add-computer', local, '#settings-add-computer'], ['use-computer', local, '#settings-use-computer'],
    ['endpoints', local, ''], ['pairing', local, ''],
  ]) {
    const f = fixture(t, origin)
    f.select(section)
    f.context.fetch = async (url, options) => {
      assert.equal(url.href, remote + '/healthz')
      assert.equal(options.redirect, 'error')
      assert.equal(options.signal.aborted, false)
      return { ok: true }
    }
    await assert.rejects(f.invokeWorkspace('connect-remote', remote, true), /客户端首页/)
    await f.invoke('connect-remote', remote)
    const base = remote + '/__dsh_console__/index.html'
    assert.deepEqual(f.loads, [base + hint])
    assert.equal(f.run('clientUrl'), base)
    assert.deepEqual(f.read('resume').endpoints, [remote])
    assert.equal(f.read('resume').destination, remote)
    assert.equal(f.run('publication'), null)
    assert.deepEqual(f.prompts, [])
  }
})

test('add excludes local service addresses, and private HTTP requires trusted network consent', async t => {
  const f = fixture(t)
  f.run(`state.webPort = 8080
    state.bindAddress = '0.0.0.0'
    localAddresses = () => ['192.168.1.4']`)
  f.select('add-computer')
  const attempted = []
  f.context.fetch = async url => { attempted.push(url.origin); return { ok: true } }
  for (const origin of [local, 'http://localhost:8080', 'http://192.168.1.4:8080']) {
    await assert.rejects(f.invoke('connect-remote', origin), /本机的登录地址/)
  }
  for (const origin of ['http://203.0.113.5', 'https://user@remote.example', 'https://remote.example/#add-computer']) {
    await assert.rejects(f.invoke('connect-remote', origin), /HTTPS/)
  }
  assert.deepEqual(f.prompts, [])
  const lan = 'http://100.75.10.2:8080'
  for (const section of ['add-computer', 'use-computer']) {
    f.select(section)
    assert.equal(await f.invoke('connect-remote', lan), false)
    const prompt = f.prompts.at(-1)
    assert.ok(prompt.detail.includes(lan) && prompt.detail.includes('Tailscale'))
    assert.equal(prompt.buttons[prompt.defaultId], '取消')
    assert.equal(prompt.cancelId, prompt.defaultId)
  }
  assert.deepEqual(attempted, [])
  assert.deepEqual(f.loads, [])
  assert.deepEqual(f.read('resume').endpoints, [])
  f.answer = 1
  await f.invoke('connect-remote', lan)
  assert.deepEqual(attempted, [lan])
  assert.deepEqual(f.loads, [lan + '/__dsh_console__/index.html#settings-use-computer'])
  assert.equal(f.run('publication'), null)
})

test('leaving a slow settings connection cancels it even after returning to the same page', async t => {
  for (const leave of ['back', 'close', 'toolbar']) {
    const f = fixture(t, local)
    f.select('add-computer')
    const pending = []
    f.context.fetch = (_, { signal }) => new Promise(resolve => pending.push({ signal, resolve }))
    const first = f.invoke('connect-remote', remote)
    if (leave === 'close') await f.invoke('return-home')
    else if (leave === 'toolbar') f.run("workspaceLayout = { left: 56, top: 87 }; openServerManager('tools')")
    else f.select('hosts')
    assert.ok(pending[0].signal.aborted)
    if (leave === 'close') f.run('settingsView = { webContents: manager }')
    f.select('add-computer')
    const next = f.invoke('connect-remote', 'https://next.example')
    pending[0].resolve({ ok: true })
    assert.equal(await first, false)
    assert.deepEqual(f.read('resume').endpoints, [])
    assert.deepEqual(f.loads, [])
    await assert.rejects(f.invoke('connect-remote', remote), /正在连接/)
    pending[1].resolve({ ok: true })
    await next
    assert.deepEqual(f.loads, ['https://next.example/__dsh_console__/index.html#settings-add-computer'])
    assert.deepEqual(f.read('resume').endpoints, ['https://next.example'])
  }
})

test('settings keep drafts until confirmation and never infer sharing from the login hint', async t => {
  const f = fixture(t, local)
  f.select('add-computer')
  f.pending()
  const draft = f.draft
  f.context.fetch = async () => ({ ok: true })
  assert.ok((await f.invoke('connect-remote', remote)).needsDraftConfirmation)
  assert.equal(f.draft, draft)
  assert.deepEqual(f.read('resume').endpoints, [])
  assert.deepEqual(f.loads, [])
  await f.invoke('connect-remote', remote, true)
  assert.deepEqual(f.loads, [remote + '/__dsh_console__/index.html#settings-add-computer'])
  assert.equal(f.draft, null)
  assert.deepEqual(f.prompts, [])
  assert.equal(f.run('publication'), null)
})

test('the home login prompt and shareable LAN addresses stay in trusted settings', async t => {
  const f = fixture(t, local)
  f.run(`state.webPort = 8080
    state.bindAddress = '0.0.0.0'
    localAddresses = () => ['192.168.1.4', '100.75.10.2', '203.0.113.4']`)
  const info = await f.invoke('host-sharing')
  assert.deepEqual([...info.localAddresses], ['http://192.168.1.4:8080', 'http://100.75.10.2:8080'])
  assert.equal(info.canJoin, false)
  assert.equal(info.localOnly, false)
  f.run("localAddresses = () => ['203.0.113.4']")
  const publicOnly = await f.invoke('host-sharing')
  assert.deepEqual([...publicOnly.localAddresses], [])
  assert.equal(publicOnly.localOnly, false, 'no shareable address does not mean loopback only')
  f.run("state.bindAddress = '127.0.0.1'")
  assert.equal((await f.invoke('host-sharing')).localOnly, true)
  assert.throws(() => f.invokeWorkspace('setup-guide', true))
  assert.throws(() => f.invokeWorkspace('host-sharing'))
  f.run("managerConnection = ''; managerOpenedFromLocal = false")
  await f.invoke('setup-guide', true)
  assert.equal(f.loads.at(-1), f.run('homeUrl') + '#add-computer')
})

test('setup preserves navigation and only offers private network addresses in trusted settings', async t => {
  const f = fixture(t, local, { qrcode: { toDataURL: value => value } })
  for (const section of ['setup', 'join', 'invite', 'hosts-setup', 'invite-setup', 'hosts-join', 'add-computer', 'use-computer']) {
    assert.equal(f.run(`normalizedSection('${section}')`), section)
  }
  assert.equal(f.run("normalizedSection('setup/other')"), 'overview')
  f.run(`state.webPort = 8080
    state.bindAddress = '0.0.0.0'
    localAddresses = () => ['192.168.1.4', '100.75.10.2', '203.0.113.4']`)
  const info = f.invoke('server-info')
  assert.deepEqual([...info.setupAddresses], ['192.168.1.4', '100.75.10.2'])
  assert.equal(info.localHost, true)
  assert.equal(JSON.stringify(info).includes(f.old.password), false)
  assert.equal(await f.invoke('pairing-qr', 'http://203.0.113.4:8080'), null)
  assert.equal(await f.invoke('pairing-qr', local), null)
  const qr = await f.invoke('pairing-qr', 'http://100.75.10.2:8080')
  assert.equal(qr.image, qr.address + '/#account=' + encodeURIComponent(f.old.account))
  assert.throws(() => f.invokeWorkspace('server-info'))
  assert.throws(() => f.invokeWorkspace('server-password'))
  await assert.rejects(f.invokeWorkspace('pairing-qr'))
  assert.throws(() => f.invokeWorkspace('home-status'))
  f.run(`win.webContents.mainFrame.url = homeUrl
    resumeState.endpoints = ['https://saved.invalid']`)
  const home = f.invokeWorkspace('home-status')
  assert.equal(home.configured, true)
  assert.equal(home.hasAddresses, true)
  assert.doesNotMatch(JSON.stringify(home), /saved.invalid|password|example.invalid/)
})

test('only the local console can identify its own default computer', t => {
  const f = fixture(t, local)
  f.run(`serverProc.exitCode = null`)
  assert.equal(f.invokeWorkspace('host-status').localHost, true)
  f.run(`publication = { enabled: false, endpoint: 'https://other.example' }`)
  assert.equal(f.invokeWorkspace('host-status').localHost, false)
  f.run(`publication = null; sharingError = 'unavailable'`)
  assert.equal(f.invokeWorkspace('host-status').localHost, false)
  const other = fixture(t, remote)
  other.run(`serverProc.exitCode = null`)
  assert.equal(other.invokeWorkspace('host-status').localHost, undefined)
})

test('a directory response cannot outlive its trusted settings window', async t => {
  const f = fixture(t)
  f.run(`workspaceHostDirectory = async () => ({ endpoint: origin, account: 'stale', hosts: [] })`)
  const pending = f.invoke('managed-hosts')
  f.run(`settingsView = null
    manager.isDestroyed = () => true
    Object.defineProperty(manager, 'mainFrame', { get() { throw Error('destroyed frame') } })`)
  const result = await pending
  assert.equal(result.account, undefined)
  assert.equal(result.hosts.length, 0)
  assert.equal(result.endpoint, '')
  await assert.rejects(f.invokeWorkspace('managed-hosts'), /仅本机设置/)
})

test('canceling stop never changes accounts or disables the current share', async t => {
  const f = fixture(t)
  f.run(`publication = { enabled: true, endpoint: origin, account: 'account', id: 'id' }
    hostProc = { exitCode: null }`)
  assert.equal(await f.invoke('change-host-sharing', 'stop', { id: 'id' }), false)
  const [prompt] = f.prompts
  assert.equal(prompt.defaultId, prompt.cancelId)
  assert.match(prompt.detail, /保留配对和会话/)
  assert.doesNotMatch(prompt.detail, /切换.*账号|改为向/)
  assert.equal(f.run('publication.enabled'), true)
})

test('a published Host survives local service shutdown and only the manager can change sharing', async t => {
  const f = fixture(t)
  f.run(`serverProc = webProc = null
    publication = { enabled: true, endpoint: origin, account: 'account', deviceId: 'published', id: 'id', key: 'private' }
    hostProc = { exitCode: null }
    writeStatus({ hostStatus: 'ready', hostDeviceId: 'published', hostMode: 'real', hostOnline: true })`)
  await f.run('stopServices()')
  assert.equal(f.run('hostOwner() === publication && hostProc.exitCode === null && state.hostOnline'), true)
  const view = await f.invoke('host-sharing')
  assert.equal(view.target.endpoint, remote)
  assert.ok(!JSON.stringify(view).includes('private'))
  assert.throws(() => f.run('requireManager({ sender: win.webContents, senderFrame: win.webContents.mainFrame })'))
  await assert.rejects(f.invoke('change-host-sharing', 'join', { id: 'old', account: 'account', endpoint: remote }), /已变化/)
  f.run('settingsView = null')
  assert.equal(f.run('localClaudeWorkspace({sender:win.webContents,senderFrame:win.webContents.mainFrame}, "other")'), false)
  assert.equal(f.run('localClaudeWorkspace({sender:win.webContents,senderFrame:win.webContents.mainFrame}, "published")'), true)
  f.run('publication.endpoint = "https://other.test"')
  assert.equal(f.run('localClaudeWorkspace({sender:win.webContents,senderFrame:win.webContents.mainFrame}, "published")'), false)
  f.run('publication.enabled = false')
  assert.equal(f.run('hostOwner()'), null)
})

test('enrollment never publishes after cancellation, navigation, stale login or a failed save', async t => {
  for (const outcome of ['cancel', 'navigation', 'login', 'save', 'success']) {
    const calls = []
    const target = { account: 'user@example.invalid', endpoint: remote }
    const f = fixture(t, remote, {
      'node:fs': { ...fs, existsSync: file => file.endsWith('standalone.mjs') || fs.existsSync(file) },
      './src/host-sharing.cjs': {
        async readWorkspaceGrant(_, contents, endpoint, account, generation, verifyOnly) {
          assert.equal(endpoint, remote)
          assert.equal(account, target.account)
          if (!generation) { calls.push('prepare'); return { generation: 'grant' } }
          assert.equal(generation, 'grant')
          assert.equal(f.prompts.length, 1)
          if (!verifyOnly) { calls.push('token'); return { deviceId: 'client', accessToken: 'test' } }
          calls.push('verify')
          return { deviceId: outcome === 'login' ? 'different' : 'client' }
        },
        async authorizeHost(_, record, operation, token) {
          calls.push(operation)
          if (operation === 'authorize') {
            assert.equal(token, 'test')
            if (outcome === 'navigation') f.run('managerConnection = local')
          } else assert.equal(record.deviceId, 'host')
          return 'host'
        },
      },
      './src/host-lifecycle.cjs': { createHostStarter: () => () => calls.push('start') },
    })
    f.context.target = target
    f.context.calls = calls
    f.context.outcome = outcome
    f.run(`settingsAttached = true
      workspaceHostDirectory = async () => ({ ...target, hosts: [] })
      resolveClaudeAdapter = () => undefined
      ensureSharedCodex = async () => {}
      sharing = {
        create: () => ({ ...target, enabled: false }),
        save() { calls.push('save'); if (outcome === 'save') throw new Error('disk') },
        discardEnrollment() { calls.push('discard') },
      }`)
    f.answer = outcome === 'cancel' ? 0 : 1
    const result = f.invoke('change-host-sharing', 'join', target)
    if (outcome === 'cancel') {
      assert.equal(await result, false)
      assert.deepEqual(calls, ['prepare'])
    } else if (outcome === 'success') {
      assert.equal(await result, true)
      assert.deepEqual(calls, ['prepare', 'token', 'authorize', 'verify', 'save', 'start'])
      assert.equal(f.run('publication.deviceId'), 'host')
      continue
    } else {
      await assert.rejects(result, /变化|改变|disk/)
      assert.deepEqual(calls.slice(-2), ['revoke', 'discard'])
      assert.ok(!calls.includes('start'))
    }
    assert.equal(f.run('publication'), null)
  }
})

test('local Claude handoff requires the current Host receipt and explicit confirmation exactly once', async t => {
  const launched = []
  const f = fixture(t, local, { './src/claude-runtime.cjs': {
    async resumeClaudeDesktop(id, cwd, current) { assert.ok(current()); launched.push([id, cwd]) },
  } })
  const id = '1956133e-6d32-4a54-961e-56c74db9eb05'
  f.run(`settingsView = null; serverProc.exitCode = null; win.isFocused = () => true
    hostProc = { exitCode: null }
    writeStatus({ hostStatus: 'ready', hostDeviceId: 'here', hostMode: 'real', hostOnline: true })`)
  const issue = () => f.run(`hostProc.claudeHandoff = { id: '${id}', receipt: 'local-only', expires: Date.now() + 60000 }`)
  const open = (host = 'here', receipt = 'local-only', dir = '/fixture') => f.invokeWorkspace('resume-claude', host, id, dir, receipt)
  issue()
  await assert.rejects(open('another'))
  await assert.rejects(open('here', 'bad'))
  await assert.rejects(open('here', 'local-only', '/path\nspoof'))
  f.run('hostProc.claudeHandoff.expires = 0')
  await assert.rejects(open())
  assert.equal(f.prompts.length, 0)
  issue()
  assert.equal(await open(), false)
  f.answer = 1
  await assert.rejects(open())
  issue()
  const pending = open()
  f.run('hostProc.claudeHandoff = null')
  await assert.rejects(pending)
  assert.deepEqual(launched, [])
  issue()
  assert.equal(await open(), true)
  await assert.rejects(open())
  assert.deepEqual(launched, [[id, '/fixture']])
})

test('disabling sharing stops access even if persisting the opt-out fails', async t => {
  const f = fixture(t)
  f.run(`publication = { enabled: true, emit() {} }
    sharing = { pause() { throw new Error('disk') } }
    writeStatus({hostOnline: true})`)
  await f.run('retirePublication()')
  assert.equal(f.run('hostOwner()'), null)
  assert.equal(f.run('state.hostOnline'), false)
  assert.match(f.run('sharingError'), /无法保存/)
})

test('macOS renderers favor smaller heaps unless explicit V8 flags are present', t => {
  const switches = new Map()
  fixture(t, remote, {}, 'darwin', switches)
  assert.equal(switches.get('js-flags'), '--optimize-for-size')
  switches.set('js-flags', '--trace-gc')
  fixture(t, remote, {}, 'darwin', switches)
  assert.equal(switches.get('js-flags'), '--trace-gc')
  switches.clear()
  fixture(t, remote, {}, 'linux', switches)
  assert.equal(switches.size, 0)
})

test('settings, tray and setup guide keep the remote workspace and attachments on cancellation', async t => {
  const f = fixture(t)
  f.pending()
  const draft = f.draft
  await f.invoke('open-console')
  await f.menu('打开控制台')
  await f.invoke('setup-guide')
  assert.equal(f.prompts.length, 3)
  assert.equal(f.draft, draft)
  assert.equal(f.read('resume').destination, remote)
  assert.deepEqual(f.loads, [])
  f.answer = 1
  await f.invoke('open-console')
  assert.deepEqual(f.loads, [local])
  assert.equal(f.read('resume').destination, 'local')
})

test('already open console focuses without a reload, deferred service reload requires confirmation', async t => {
  const f = fixture(t, local)
  f.pending()
  await f.menu('打开控制台')
  await f.menu('返回 XW Code 主页')
  assert.equal(f.prompts.length, 0)
  f.run('settingsView = { webContents: manager }; reloadWorkspaceOnReturn = true')
  await f.invoke('return-home')
  assert.equal(f.prompts.length, 1)
  assert.deepEqual(f.loads, [])
  assert.equal(f.draft.text, '待发送')
})

test('switch server uses existing draft dialog without a second native prompt', async t => {
  const f = fixture(t)
  f.pending()
  assert.equal((await f.invoke('connect-remote', local)).needsDraftConfirmation, true)
  assert.deepEqual(f.loads, [])
  await f.invoke('connect-remote', local, true)
  assert.deepEqual(f.loads, [local])
  assert.equal(f.prompts.length, 0)
})

test('server manager focuses discard while an unconfirmed close keeps the draft', () => {
  const html = fs.readFileSync(require.resolve('../src/server-manager.html'), 'utf8')
  const dialog = html.match(/<dialog[^>]*id="switch-draft-confirmation"[^>]*>[\s\S]*?<\/dialog>/)[0]
  assert.deepEqual(dialog.match(/<button[^>]*autofocus[^>]*>/g), ['<button value="discard" autofocus>'])
  assert.match(dialog, /<button value="keep">保留草稿<\/button>/)
})

test('the native server switch defaults to discard, with Escape keeping the draft', async t => {
  const f = fixture(t)
  f.pending()
  f.run(`
    settingsView = null
    dialog.showMessageBox = (_win, options) => {
      win.prompt = options
      return { response: options[win.selection] }
    }
  `)
  const choose = key => {
    f.context.win.selection = key
    return f.run('connectLoginServer({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, local, true)')
  }
  assert.equal(await choose('cancelId'), false)
  const prompt = f.context.win.prompt
  assert.equal(prompt.buttons[prompt.cancelId], '保留草稿')
  assert.equal(prompt.buttons[prompt.defaultId], '放弃草稿')
  assert.equal(f.draft.text, '待发送')
  assert.deepEqual(f.loads, [])
  assert.equal(await choose('defaultId'), true)
  assert.deepEqual(f.loads, [local])
  assert.equal(f.draft, null)
})

test('closing settings refreshes the workspace only when it will remain open', t => {
  for (const stopping of [false, true]) {
    const f = fixture(t, local)
    const messages = []
    f.context.win.webContents.send = (...args) => messages.push(args)
    f.run(`settingsAttached = true; shuttingDown = ${stopping}; disposeSettingsView()`)
    assert.deepEqual(messages, stopping ? [] : [['desktop:settings-visibility', null]])
    assert.equal(f.run('settingsView'), null)
  }
})

test('quit protects a draft, while an installation keeps its own restart confirmation', t => {
  const f = fixture(t)
  f.pending()
  f.quit()
  assert.equal(f.prompts.length, 1)
  assert.equal(f.run('shuttingDown'), false)
  f.run("updater.snapshot = () => ({ phase: 'installing' })")
  f.quit()
  assert.equal(f.prompts.length, 1)
  assert.equal(f.run('shuttingDown'), false)
})

test('stopping while the old children drain cancels a restart before binding a new port', async t => {
  const f = fixture(t)
  const drain = Promise.withResolvers()
  const closing = Promise.withResolvers()
  f.context.killChild = async child => { if (child) { closing.resolve(); await drain.promise } }
  f.context.startServices = () => assert.fail('cancelled restart must not spawn services')
  const restart = assert.rejects(f.invoke('restart-services'), /取消启动/)
  await closing.promise
  const stop = f.invoke('toggle-server', false)
  drain.resolve()
  await Promise.all([stop, restart])
  assert.equal(f.run('serverProc || webProc || hostProc'), null)
  const status = f.read('desktop-status')
  assert.equal(status.phase, 'stopped')
  assert.equal(status.serverPid + status.webPid + status.hostPid, 0)
  assert.equal(f.read('resume').running, false)
  assert.deepEqual(f.loads, [])
})

test('waiting for Host readiness leaves the old settings on disk and permits a stop', async t => {
  const f = fixture(t)
  const waiting = Promise.withResolvers()
  const ready = Promise.withResolvers()
  f.context.killChild = async () => {}
  f.context.startServices = async (startupSignal, network) => {
    waiting.resolve(network)
    return { url: local, hostReady: ready.promise, startupSignal }
  }
  const config = { enabled: true, address: '0.0.0.0', port: 8081, password: 'replacement-password' }
  const save = assert.rejects(f.invoke('server-configure', config), /取消启动/)
  assert.equal((await waiting.promise).port, config.port)
  assert.equal(f.run('readNetworkConfig().port'), config.port)
  assert.equal(f.read('network').enabled, false)
  assert.equal(f.read('credentials').password, f.old.password)
  await f.invoke('toggle-server', false)
  await save
  ready.resolve()
  assert.equal(f.read('resume').running, false)
  assert.equal(f.run('readNetworkConfig().port'), 8080)
  assert.equal(f.read('network').enabled, false)
  assert.equal(f.read('credentials').password, f.old.password)
  await f.invoke('server-configure', config)
  assert.equal(f.read('network').port, config.port)
  assert.equal(f.read('credentials').password, config.password)
  assert.equal(f.read('resume').running, true)
})

test('failed candidate startup restores the prior running service and account', async t => {
  const f = fixture(t)
  f.context.killChild = async () => {}
  const attempts = []
  f.context.startServices = async startupSignal => {
    attempts.push([f.run('readNetworkConfig().port'), f.run('credentials.password')])
    if (attempts.length === 1) throw Error('port occupied')
    return { url: local, hostReady: Promise.resolve(), startupSignal }
  }
  await assert.rejects(f.invoke('server-configure', {port: 9000, password: 'changed-password'}), /port occupied/)
  assert.deepEqual(attempts, [[9000, 'changed-password'], [8080, f.old.password]])
  assert.equal(f.read('network').port, 8080)
  assert.equal(f.read('credentials').password, f.old.password)
  assert.equal(f.read('resume').running, true)
})

test('host log opens the runtime log when available and keeps the process log accessible', t => {
  const f = fixture(t)
  const wrapper = path.join(f.profile, 'logs', 'host.log')
  const runtime = path.join(f.profile, 'host', 'logs', 'host.log')
  fs.mkdirSync(path.dirname(wrapper), { recursive: true })
  fs.writeFileSync(wrapper, 'process output')
  f.invoke('host-open-log')
  fs.mkdirSync(path.dirname(runtime), { recursive: true })
  fs.writeFileSync(runtime, 'host runtime output')
  f.invoke('host-open-log')
  f.invoke('host-open-log', true)
  assert.deepEqual(f.opened, [wrapper, runtime, wrapper])
})

test('only a hidden, untouched remote sign-in window can be released, and reopening keeps its target', t => {
  const f = fixture(t)
  f.run(`
    settingsView = null
    tray = {}
    let visible = false
    Object.assign(win, {
      isVisible: () => visible, isFullScreen: () => false, isMaximized: () => false,
      getBounds: () => ({ width: 1110, height: 750 }),
      destroy: () => { win.released = true },
    })
    win.webContents.isLoadingMainFrame = () => false
    function release() {
      ipcMain.emit('desktop:empty-login', { sender: win.webContents, senderFrame: win.webContents.mainFrame })
    }
  `)
  // An IPC reply can be overtaken by a restore, a new draft, or navigation.
  for (const guard of ['visible', 'workspaceHasDrafts', 'switchingEndpoint']) {
    f.run(guard + ' = true; release(); ' + guard + ' = false')
    assert.equal(f.run('win.released'), undefined)
  }
  f.run('release()')
  assert.equal(f.run('mainWindow'), null)
  assert.equal(f.run('win.released'), true)
  assert.equal(f.run('sleepingLogin.bounds.width'), 1110)
  f.run('createWindow = url => { win.target = url; return win }; showWindow()')
  assert.equal(f.run('mainWindow.target'), remote + '/__dsh_console__/index.html')
})

test('a local console is never released by a login notification', t => {
  const f = fixture(t, local)
  f.run(`
    settingsView = null
    tray = {}
    win.isVisible = win.isFullScreen = win.isMaximized = win.webContents.isLoadingMainFrame = () => false
    ipcMain.emit('desktop:empty-login', { sender: win.webContents, senderFrame: win.webContents.mainFrame })
  `)
  assert.equal(f.run('mainWindow === win'), true)
})

test('a sleeping sign-in window opens the local console without an intermediate remote load', t => {
  const f = fixture(t)
  f.run(`
    settingsView = null
    mainWindow = null
    sleepingLogin = { url: clientUrl }
    const targets = []
    createWindow = url => { targets.push(url); return win }
    openConsole()
  `)
  assert.deepEqual(Array.from(f.run('targets')), [local])
  assert.equal(f.read('resume').destination, 'local')
  assert.deepEqual(f.loads, [])
})

test('preload preserves sign-in state after a gesture, autofill, edits or a login attempt', () => {
  const ipc = new EventEmitter()
  const sent = []
  ipc.send = name => sent.push(name)
  const location = new URL(remote + '/__dsh_console__/index.html')
  const userActivation = { hasBeenActive: false }
  const fields = {
    '#login-email': { value: '' }, '#login-password': { value: '' },
    '#login-server': { value: remote }, 'button[type=submit]:enabled': {},
  }
  const form = { querySelector: selector => fields[selector] }
  const document = { hidden: true, querySelector: () => form }
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload.js'), 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld: noop }, ipcRenderer: ipc }),
    process: { argv: ['--xw-login-servers'], isMainFrame: true, platform: 'darwin' },
    window: { addEventListener: noop }, navigator: { userActivation }, document, location,
  })
  const check = () => ipc.emit('desktop:check-empty-login')
  userActivation.hasBeenActive = true
  check()
  userActivation.hasBeenActive = false
  document.hidden = false
  check()
  document.hidden = true
  for (const [key, value] of Object.entries({
    '#login-email': { value: 'user@example.invalid' }, '#login-password': { value: 'autofill' },
    '#login-server': { value: local }, '[role=alert]': {}, 'button[type=submit]:enabled': null,
  })) {
    const original = fields[key]
    fields[key] = value
    check()
    fields[key] = original
  }
  assert.deepEqual(sent, [])
  check()
  assert.deepEqual(sent, ['desktop:empty-login'])
})

test('loopback mode shuts the shared child down once, LAN mode stops each listener independently', async t => {
  const f = fixture(t, local)
  const stops = []
  f.context.stop = (child, name, options) => stops.push([child.pid, name, !!options?.gracefulIpc])
  await f.run('killChild = stop; webProc = serverProc; stopServices()')
  assert.deepEqual(stops, [[101, 'server', true]])
  assert.equal(f.run('serverProc || webProc'), null)
  stops.length = 0
  await f.run('serverProc = {pid: 201}; webProc = {pid: 202}; stopServices()')
  assert.deepEqual(stops, [[201, 'server', false], [202, 'web', true]])
})

test('desktop activity animations follow window focus and page visibility', () => {
  const events = new EventEmitter()
  const addEventListener = events.on.bind(events)
  const attrs = new Set()
  const root = {
    dataset: {}, hasAttribute: name => attrs.has(name),
    toggleAttribute: (name, value) => value ? attrs.add(name) : attrs.delete(name),
  }
  const document = {
    addEventListener, getElementById: () => null, documentElement: root,
    hidden: false, hasFocus: () => false,
  }
  class Observer { observe() {} }
  vm.runInNewContext(fs.readFileSync(require.resolve('../preload.js'), 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld: noop }, ipcRenderer: Object.assign(new EventEmitter(), { sendSync: noop }) }),
    process: { argv: [], isMainFrame: true, platform: 'darwin' },
    window: { addEventListener }, document, location: new URL(local),
    MutationObserver: Observer, ResizeObserver: Observer,
  })
  const inactive = () => attrs.has('data-desktop-inactive')
  events.emit('DOMContentLoaded')
  assert.ok(inactive())
  document.hasFocus = () => true
  events.emit('focus')
  assert.ok(!inactive())
  document.hidden = true
  events.emit('visibilitychange')
  assert.ok(inactive())
  document.hidden = false
  events.emit('visibilitychange')
  assert.ok(!inactive())
  document.hasFocus = () => false
  events.emit('blur')
  assert.ok(inactive())
})

// Exercise the actual service queue, spawn handlers and health checks with
// in-memory child processes. No prepared resources or TCP listeners required.
function serviceFixture(t, { host = false, prepared = true, platform = 'linux' } = {}) {
  const children = []
  function spawn(_executable, args) {
    const child = Object.assign(new EventEmitter(), {
      args: [...args],
      pid: 200 + children.length, exitCode: null, signalCode: null,
      exit(code, signal = null) {
        this.exitCode = code
        this.signalCode = signal
        this.emit('exit', code, signal)
      },
    })
    children.push(child)
    return child
  }
  const f = fixture(t, remote, {
    'node:child_process': { spawn },
    'node:fs': { ...fs, existsSync(file) {
      if (path.basename(file) === 'xw-local-relay.mjs') return prepared
      return ['main.js', 'web-server.mjs', 'standalone.mjs', 'stub-host.mjs'].includes(path.basename(file)) || fs.existsSync(file)
    } },
    './src/web-port.cjs': { ...require('../src/web-port.cjs'), checkWebPort: noop, probePort: () => 18080 },
    './src/shared-codex.cjs': { resolveSharedCodexBinary: () => 'mock', startSharedCodex: () => f.startCodex() },
  }, platform)
  Object.assign(f.context, {
    fetch: async () => ({ ok: true, json: async () => ({ status: 'ok' }) }),
    connectionHistory: () => ({ observe: noop }), openLog: noop, killChild: async () => {},
    hostWorkingDirectory: () => f.profile, resolveClaudeAdapter: noop,
    resolveHostEntry: () => ({ mode: 'real', entry: path.join(f.profile, 'standalone.mjs') }),
  })
  if (!host) f.context.startHost = noop
  return Object.assign(f, { children })
}

test('an unexpected shared exit while Codex starts rolls back before launching the candidate Host', async t => {
  const f = serviceFixture(t)
  const hosts = []
  f.context.startHost = () => hosts.push(f.run('state.webPort'))
  let disposed = false
  f.startCodex = () => {
    f.children[0].exit(null, 'SIGKILL')
    return { stop() { disposed = true } }
  }
  await assert.rejects(f.invoke('server-configure', { port: 9000, sharedCodex: true }), /server exited.*SIGKILL/)
  assert.ok(disposed)
  assert.deepEqual(hosts, [8080])
  assert.equal(f.read('network').port, 8080)
  assert.equal(f.read('desktop-status').phase, 'ready')
})

test('a LAN Web exit interrupts a pending Host and preserves the prior credentials', async t => {
  const f = serviceFixture(t)
  const waiting = Promise.withResolvers()
  f.context.startHost = () => {
    if (f.run('state.webPort') !== 9000) return
    waiting.resolve()
    return new Promise(noop)
  }
  const save = assert.rejects(f.invoke('server-configure', {
    enabled: true, address: '0.0.0.0', port: 9000, password: 'replacement-password',
  }), /web exited/)
  await waiting.promise
  f.children[1].exit(1)
  await save
  assert.equal(f.read('credentials').password, f.old.password)
  assert.equal(f.read('desktop-status').webPort, 8080)
})

test('unexpected exit clears only the failed process IDs, including both shared roles', async t => {
  const f = serviceFixture(t)
  await f.invoke('server-configure', { port: 8080 })
  f.children[0].exit(1)
  const shared = f.read('desktop-status')
  assert.equal(shared.phase, 'degraded')
  assert.equal(shared.webPid + shared.serverPid, 0)
  await f.invoke('server-configure', { port: 8080, enabled: true, address: '0.0.0.0' })
  f.children[2].exit(1)
  const split = f.read('desktop-status')
  assert.equal(split.phase, 'degraded')
  assert.equal(split.webPid, 0)
  assert.equal(split.serverPid, f.children[1].pid)
})

test('a failed spawn cancels the outstanding health request even without an exit event', async t => {
  const f = serviceFixture(t)
  const pending = Promise.withResolvers()
  const fetch = f.context.fetch
  f.context.fetch = (_url, { signal }) => {
    f.context.fetch = fetch
    pending.resolve()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }
  const save = assert.rejects(f.invoke('server-configure', { port: 9000 }), /spawn failed/)
  await pending.promise
  const child = f.children[0]
  child.pid = undefined
  child.emit('error', new Error('spawn failed'))
  await save
  assert.equal(f.read('desktop-status').webPort, 8080)
})

test('a lost Relay stops the Host launch even when DSH detection succeeds later', async t => {
  const f = serviceFixture(t, { host: true })
  const probe = Promise.withResolvers()
  const probing = Promise.withResolvers()
  f.context.detect = () => { probing.resolve(); return probe.promise }
  f.run('dshMaintenance.runtimeForStart = detect')
  const { hostReady } = await f.run('startServices(new AbortController().signal, { port: 8080 })')
  await probing.promise
  f.children[0].exit(null, 'SIGKILL')
  probe.resolve({ executable: 'unused', cli: 'unused' })
  assert.equal((await hostReady).error, 'server stopped')
  assert.equal(f.children.length, 1)
  assert.match(f.read('desktop-status').lastError, /server exited.*SIGKILL/)
})

test('Relay loss cancels an in-flight Host probe and suppresses the stub fallback', async t => {
  const f = serviceFixture(t, { host: true })
  const checking = Promise.withResolvers()
  const fetch = f.context.fetch
  f.context.fetch = (url, { signal }) => {
    if (!url.endsWith('/health')) return fetch()
    checking.resolve()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  }
  const stops = []
  f.context.killChild = async child => { stops.push(child.pid) }
  const { hostReady } = await f.run('startServices(new AbortController().signal, { port: 8080 })')
  await checking.promise
  f.children[0].exit(1)
  assert.equal((await hostReady).error, 'server stopped')
  assert.equal(f.children.length, 2)
  assert.deepEqual(stops, [f.children[1].pid])
  assert.equal(f.children[0].listenerCount('exit'), 1)
  const status = f.read('desktop-status')
  assert.equal(status.hostPid, 0)
  assert.equal(status.hostStatus, 'error')
  assert.match(status.lastError, /server exited/)
})

test('standalone Host shutdown signals immediately and overlapping stops wait for the same exit', async t => {
  const f = fixture(t)
  const calls = []
  const child = f.context.child = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, send: () => calls.push('ipc'), kill: signal => calls.push(signal),
  })
  const stop = f.run("state.hostMode = 'real'; hostProc = child; stopHost()")
  let drained = false
  const again = f.run('stopHost()').then(() => { drained = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(drained, false)
  assert.deepEqual(calls, ['SIGTERM'])
  child.emit('close')
  await Promise.all([stop, again])
})

test('development startup explains stale loopback resources before spawning the old Web server', async t => {
  const f = serviceFixture(t, { prepared: false })
  await assert.rejects(f.run('startServices(new AbortController().signal, { port: 8080 })'), /npm run prepare/)
  assert.equal(f.children.length, 0)
})

test('the standalone Host uses the smaller heap policy on macOS only', async t => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const f = serviceFixture(t, { host: true, platform })
    f.context.startHostMonitor = noop
    f.context.fetch = async () => ({ ok: true, json: async () => ({ status: 'ready', online: true, backends: [{}] }) })
    const { hostReady } = await f.run('startServices(new AbortController().signal, { port: 8080 })')
    await hostReady
    const entry = path.join(f.profile, 'standalone.mjs')
    assert.deepEqual(f.children[1].args, platform === 'darwin' ? ['--optimize-for-size', entry] : [entry])
  }
})

test('losing a Relay leaves an already running Host alone', async t => {
  const f = serviceFixture(t, { host: true })
  f.context.startHostMonitor = noop
  f.context.fetch = async () => ({ ok: true, json: async () => ({ status: 'ready', online: true, backends: [{}] }) })
  const { hostReady } = await f.run('startServices(new AbortController().signal, { port: 8080 })')
  await hostReady
  const [relay, host] = f.children
  assert.equal(f.read('desktop-status').hostStatus, 'ready')
  assert.equal(relay.listenerCount('exit'), 1)
  relay.exit(1)
  assert.equal(f.run('hostProc'), host)
  assert.equal(f.read('desktop-status').hostOnline, false)
})
