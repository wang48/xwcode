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
    webContents: { mainFrame: { url, get origin() { return new URL(this.url).origin } },
      isDestroyed: () => false, getURL: () => url, focus: noop, send: noop },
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
    managerWorkspaceOrigin = origin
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
  f.invokeAs = (name, sender, senderFrame) => handlers.get('desktop:' + name)({ sender, senderFrame })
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

test('application and connection menus keep distinct destinations on Windows, macOS and Linux', t => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const f = fixture(t, remote, {}, platform)
    const visited = []
    f.context.visit = section => visited.push(section)
    f.run('openServerManager = section => visit(section)')
    const native = platform === 'win32' ? null : f.run('platformMenus(process.platform)')
    const app = native ? native[0].submenu : f.run('workspaceMenu("file")')
    const connections = native ? native.find(item => item.label === '连接').submenu : f.run('workspaceMenu("connections")')
    assert.ok(app.some(item => item.label === '设置…'))
    assert.ok(app.some(item => item.role === 'quit' || item.label === '退出'))
    assert.ok(!app.some(item => /登录|连接|扫码/.test(item.label)))
    app.find(item => item.label === '应用与维护…').click()
    for (const label of ['我的电脑…', '从这台电脑连接其他设备…', '更换登录地址…', '扫码连接…', '自建登录地址…']) {
      connections.find(item => item.label === label).click()
    }
    assert.deepEqual(visited, ['tools', 'hosts', 'use-computer', 'endpoints', 'pairing', 'network'])
    assert.ok(!connections.some(item => /退出|密码|复制/.test(item.label)))
  }
})

test('desktop home sends distinct one-time navigation hints for sharing and choosing another device', async t => {
  for (const [route, hint] of [['#connect', ''], ['#use-computer', '#use-computer'], ['#add-computer', '#add-computer']]) {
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

test('choosing other devices on a self-hosted address does not automatically open the local Agent', async t => {
  const f = fixture(t)
  f.select('use-computer')
  await f.invoke('connect-remote', local)
  assert.deepEqual(f.loads, [local + '/#use-computer'])
  assert.equal(f.run('publication'), null)
  assert.equal(f.prompts.length, 0)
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

test('local maintenance IPC requires a live settings document and rejects stale frames', async t => {
  for (const origin of [local, remote]) {
    const f = fixture(t, origin)
    const { manager } = f.context
    for (const method of ['get-status', 'get-credentials', 'copy-address', 'copy-text', 'open-data', 'open-logs', 'host-open-log']) {
      assert.throws(() => f.invokeWorkspace(method), /仅本机设置/)
    }
    await assert.rejects(f.invokeWorkspace('restart-services'), /仅本机设置/)
    assert.deepEqual(f.opened, [])
    assert.equal(f.invoke('get-credentials').account, f.old.account)
    f.invoke('open-data')
    assert.deepEqual(f.opened, [f.profile])
    assert.throws(() => f.invokeAs('get-status', manager, { url: manager.mainFrame.url }), /仅本机设置/)
    assert.throws(() => f.invokeAs('get-status', manager, null), /仅本机设置/)
    manager.mainFrame.detached = true
    assert.throws(() => f.invoke('server-password'), /仅本机设置/)
    manager.mainFrame.detached = false
    manager.isDestroyed = () => true
    assert.throws(() => f.invoke('open-data'), /仅本机设置/)
    assert.deepEqual(f.opened, [f.profile])
  }
})

test('only trusted local documents can read Host diagnostics or request a capture', async t => {
  const f = fixture(t)
  f.run('state.hostPid = 100; state.hostHealth = { backends: [] }')
  assert.deepEqual(Object.keys(f.invokeWorkspace('host-status')), [])
  assert.throws(() => f.invokeWorkspace('open-pairing'), /本机/)
  assert.throws(() => f.invokeWorkspace('quit'), /本机/)
  await assert.rejects(f.invokeWorkspace('capture-window'), /本机/)
  f.run('win.webContents.mainFrame.url = homeUrl')
  assert.equal(f.invokeWorkspace('host-status').hostPid, 100)
  f.run('win.capturePage = async () => { win.webContents.mainFrame = { url: homeUrl }; return {} }')
  await assert.rejects(f.invokeWorkspace('capture-window'), /本机/)
  assert.equal(fs.existsSync(path.join(f.profile, 'captures')), false)
  f.run("win.webContents.mainFrame.url = homeUrl + '?other'")
  assert.deepEqual(Object.keys(f.invokeWorkspace('host-status')), [])
})

test('local login rechecks the active frame and service after awaiting a response', async t => {
  for (const change of ['', 'win.webContents.mainFrame.detached = true', 'serverProc = { exitCode: null }',
    'Object.defineProperty(win.webContents.mainFrame, "origin", { value: "null" })',
    'win.webContents.mainFrame.url = homeUrl', 'credentials = { ...credentials, account: "changed" }']) {
    const f = fixture(t, local)
    f.run('serverProc.exitCode = null')
    f.context.fetch = async () => ({ ok: true, json: async () => {
      if (change) f.run(change)
      return { account: f.old.account, token: 'fixture' }
    } })
    if (change) await assert.rejects(f.invokeWorkspace('local-login'), /本机控制台登录/)
    else assert.equal((await f.invokeWorkspace('local-login')).account, f.old.account)
  }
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
  assert.ok(!JSON.stringify(view).includes('"private"'))
  assert.equal(Object.hasOwn(view.target, 'key'), false)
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
  const issue = () => f.run(`hostProc.claudeHandoff = { id: '${id}', cwd: '/fixture', receipt: 'local-only', expires: Date.now() + 60000 }`)
  const open = (host = 'here', receipt = 'local-only', dir = '/fixture') => f.invokeWorkspace('resume-claude', host, id, dir, receipt)
  issue()
  await assert.rejects(open('another'))
  await assert.rejects(open('here', 'bad'))
  await assert.rejects(open('here', 'local-only', '/another-worktree'))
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

test('Windows tray uses the same multi-size ICO as the window, without changing other platforms', t => {
  const windows = fixture(t, remote, {}, 'win32')
  assert.equal(windows.run('TRAY_ICON'), windows.run('WINDOW_ICON'))
  assert.equal(path.basename(windows.run('TRAY_ICON')), 'icon.ico')
  assert.equal(path.basename(fixture(t, remote, {}, 'darwin').run('TRAY_ICON')), 'trayTemplate.png')
  assert.equal(path.basename(fixture(t).run('TRAY_ICON')), 'tray.png')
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

test('local settings follow the newly saved address and login before the old workspace reloads', async t => {
  for (const port of [8080, 8090]) {
    const f = fixture(t, local)
    const next = 'http://127.0.0.1:' + port
    f.run(`workspaceHostDirectory = async () => ({ endpoint: local, account: credentials.account, hosts: [{ deviceId: 'old' }] })`)
    f.context.killChild = async () => {}
    f.context.startServices = async startupSignal => {
      f.run(`serverProc = { pid: 202, exitCode: null, signalCode: null }
        readRelayClients = async () => [{ role: 'host', deviceId: 'new' }, { role: 'client', deviceId: 'phone' }]
        writeStatus({ phase: 'ready', url: '${next}', hostDeviceId: 'new' })`)
      return { url: next, hostReady: Promise.resolve(), startupSignal }
    }
    await f.invoke('server-configure', { port, account: 'changed@example.invalid' })
    assert.equal(f.invoke('list-endpoints').current, next)
    const directory = await f.invoke('managed-hosts')
    assert.equal(directory.account, 'changed@example.invalid')
    assert.equal(directory.endpoint, next)
    assert.deepEqual(Array.from(directory.hosts, host => host.deviceId), ['new'])
    assert.equal(directory.thisHostId, 'new')
    assert.equal(directory.requiresPassword, false)
    await assert.rejects(f.invoke('remove-managed-host', {
      endpoint: local, account: f.old.account, deviceId: 'old',
    }), /重新选择|账号已变化/)
    await assert.rejects(f.invokeWorkspace('managed-hosts'), /仅本机设置/)
    assert.throws(() => f.invokeWorkspace('server-password'), /仅本机设置/)
    assert.equal(f.run('reloadWorkspaceOnReturn'), true)
    assert.deepEqual(f.loads, [])
    await f.invoke('return-home')
    assert.deepEqual(f.loads, [next])
  }
})

test('local configuration from a remote workspace keeps its account and never exposes the local Relay directory', async t => {
  const f = fixture(t, remote)
  f.context.killChild = async () => {}
  f.context.startServices = async startupSignal => {
    f.run(`serverProc = { pid: 202, exitCode: null, signalCode: null }
      workspaceHostDirectory = async () => ({ endpoint: origin, account: 'remote@example.invalid', hosts: [{ deviceId: 'remote' }] })
      readRelayClients = async () => { throw Error('remote settings must not read local devices') }
      writeStatus({ phase: 'ready', url: 'http://127.0.0.1:8090', hostDeviceId: 'local' })`)
    return { url: 'http://127.0.0.1:8090', hostReady: Promise.resolve(), startupSignal }
  }
  await f.invoke('server-configure', { port: 8090, account: 'changed@example.invalid' })
  assert.equal(f.invoke('list-endpoints').current, remote)
  const directory = await f.invoke('managed-hosts')
  assert.equal(directory.endpoint, remote)
  assert.equal(directory.account, 'remote@example.invalid')
  assert.equal(directory.requiresPassword, true)
  assert.equal(directory.thisHostId, undefined)
  assert.equal(f.read('resume').destination, remote)
  assert.equal(f.run('reloadWorkspaceOnReturn'), false)
})

test('a pending local directory read cannot overwrite the current login after a restart', async t => {
  const f = fixture(t, local)
  const old = Promise.withResolvers()
  f.context.workspaceHostDirectory = () => old.promise
  const pending = f.invoke('managed-hosts')
  f.run("serverProc = { pid: 202 }; credentials.account = 'new@example.invalid'")
  old.resolve({ endpoint: local, account: f.old.account, hosts: [] })
  await assert.rejects(pending, /服务器已切换/)
})

test('a workspace remount during a service change cannot close the settings editor', async t => {
  const f = fixture(t, local)
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const operation = f.context.changeServices(() => { entered.resolve(); return finish.promise })
  await entered.promise
  try {
    f.run(`workspaceLayout = { left: 56, top: 87 }
      ipcMain.emit('desktop:workspace-layout', { sender: win.webContents, senderFrame: win.webContents.mainFrame }, null)`)
    assert.equal(f.run('settingsView?.webContents === manager'), true)
    assert.deepEqual(f.loads, [])
  } finally {
    finish.resolve()
    await operation
  }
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
function serviceFixture(t, { host = false, prepared = true, platform = 'linux', modules = {} } = {}) {
  const children = []
  function spawn(_executable, args, { env }) {
    const child = Object.assign(new EventEmitter(), {
      args: [...args], env,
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
    './src/shared-codex.cjs': { resolveSharedCodexBinary: () => f.codexBinary, startSharedCodex: options => f.startCodex(options) },
    './src/claude-runtime.cjs': { claudeDesktopInstalled: () => false, claudeDesktopIntegration: async () => ({ installed: false }) },
    ...modules,
  }, platform)
  Object.assign(f.context, {
    fetch: async () => ({ ok: true, json: async () => ({ status: 'ok' }) }),
    connectionHistory: () => ({ observe: noop }), openLog: noop, killChild: async () => {},
    hostWorkingDirectory: () => f.profile, resolveClaudeAdapter: noop,
    resolveHostEntry: () => ({ mode: 'real', entry: path.join(f.profile, 'standalone.mjs') }),
  })
  if (!host) f.context.startHost = noop
  return Object.assign(f, { children, codexBinary: 'mock', startCodex: () => ({ running: true, stop: noop }) })
}

async function desktopFixture(t, mode = 'text', { platform = 'darwin', disabled, legacy, published, loopback } = {}) {
  const probes = []
  const stops = []
  const runtime = { installed: true, mode }
  const f = serviceFixture(t, { host: true, platform, modules: {
    'node:os': { hostname: () => 'Test computer', homedir: () => os.tmpdir(), networkInterfaces: () => ({}) },
    './src/claude-runtime.cjs': {
      claudeDesktopInstalled: () => runtime.installed,
      claudeDesktopIntegration: legacy ? undefined : async ({ adapter }) => {
        probes.push(adapter)
        await runtime.beforeProbe?.()
        return { ...runtime }
      },
      resolveNodeExecutable: () => path.join(f.profile, 'node'), resolveClaudeExecutable: () => runtime.binary,
      resumeClaudeDesktop: (...args) => runtime.resume(...args),
    },
  } })
  runtime.binary = path.join(f.profile, 'CLI directory', 'claude')
  const owner = Object.assign(new EventEmitter(), { enabled: true, endpoint: remote, account: 'published@example.invalid',
    deviceId: 'host-1', id: 'enrollment-1', dataDir: path.join(f.profile, 'published-hosts', 'host-1') })
  const monitor = f.run('startHostMonitor')
  Object.assign(f.context, {
    relay: Object.assign(new EventEmitter(), { pid: 101, exitCode: null, signalCode: null }),
    publishedOwner: published ? owner : null,
    startHostMonitor: noop, resolveClaudeAdapter: () => runtime.mode === 'acp' ? 'adapter.cjs' : '',
    killChild: async (child, name) => { stops.push(name); child.exit(0) },
    fetch: async () => ({ json: async () => ({ status: 'ready', online: true, backends: [{ backend: 'fixture' }] }) }),
  })
  f.run(`settingsAttached = true
    serverProc = relay
    publication = publishedOwner
    state.bindAddress = '${loopback ? "127.0.0.1" : "0.0.0.0"}'
    managerConnection = 'https://unrelated.invalid'
    dshMaintenance.runtimeForStart = () => null
    process.execPath = path.join(state.userData, 'electron')
    Object.assign(process.env, { XW_CLAUDE_DESKTOP: 'acp', DSH_HOST_CLAUDE_COMMAND: 'stale', DSH_HOST_CLAUDE_NODE: 'stale',
      DSH_CLAUDE_ACP_ENTRY: 'stale', DSH_HOST_CLAUDE_ARGS: 'stale', CLAUDE_CODE_EXECUTABLE: 'unvalidated' })`)
  if (disabled) f.run(`process.env.DSH_HOST_CLAUDE = '0'`)
  f.select('hosts')
  const access = () => f.invoke('host-sharing').claudeDesktop
  const set = (enabled, token = access()?.token) => f.invoke('set-claude-desktop', enabled, token)
  const env = () => f.children.at(-1).env
  const restart = () => f.run('startEmbeddedHost()')
  assert.equal((await restart()).mode, 'real')
  return Object.assign(f, { probes, runtime, stops, owner, access, set, env, restart, monitor })
}

test('a published Host keeps retrying a control outage without reporting an online computer', async t => {
  const f = await desktopFixture(t, 'text', { published: true })
  const data = { status: 'ready', online: false, reconnecting: true, backends: [{}], connectionError: 'CONNECTION_FAILED' }
  f.context.fetch = async () => ({ json: async () => data })
  f.context.sleep = async () => { throw new Error('unexpected readiness timeout') }
  const result = await f.restart()
  assert.equal(result.error, undefined)
  assert.equal(f.run('hostProc.pid'), f.children.at(-1).pid)
  assert.equal(f.read('desktop-status').hostOnline, false)
  assert.equal(f.stops.length, 1, 'only the old fixture process was stopped')
  const issue = (...args) => f.invokeWorkspace('published-host-issue', ...args)
  const { account, deviceId } = f.owner
  assert.match(issue(account, deviceId), /正在自动重连/)
  assert.equal(issue(account, 'other'), undefined)
  assert.equal(issue('other', deviceId), undefined)
  assert.equal(f.invoke('published-host-issue', account, deviceId), undefined)
  f.run("win.webContents.mainFrame.url = 'https://other.invalid/__dsh_console__/index.html'")
  assert.equal(issue(account, deviceId), undefined)
  f.run('win.webContents.mainFrame.url = clientUrl')
  let tick
  f.context.setInterval = callback => { tick = callback; return {} }
  f.monitor(18080)
  f.context.fetch = async () => ({ json: async () => ({ ...data, reconnecting: false, connectionError: 'SERVER_CREDENTIALS_BUSY' }) })
  await tick()
  assert.equal(f.read('desktop-status').hostStatus, 'error')
  assert.match(issue(account, deviceId), /SERVER_CREDENTIALS_BUSY/)
  f.context.fetch = async () => ({ json: async () => ({ ...data, online: true, reconnecting: false }) })
  await tick()
  assert.equal(issue(account, deviceId), undefined)
  assert.equal(f.read('desktop-status').hostOnline, true)
  assert.equal(f.read('desktop-status').hostStatus, 'ready')
  assert.equal(f.read('desktop-status').lastError, '')
  assert.equal(f.stops.length, 1)
  f.context.fetch = async () => ({ json: async () => data })
  await tick()
  assert.match(issue(account, deviceId), /正在自动重连/)
  f.context.clearInterval = noop
  f.children.at(-1).exit(1)
  assert.equal(issue(account, deviceId), undefined)
})

test('a published refresh lock surfaces immediately without gateway fallback or loss of the pairing', async t => {
  const f = await desktopFixture(t, 'text', { published: true })
  f.context.fetch = async () => ({ json: async () => ({
    status: 'ready', online: false, reconnecting: false, backends: [{}],
    connectionError: 'SERVER_CREDENTIALS_BUSY', error: 'private-detail',
  }) })
  f.context.sleep = async () => { throw new Error('unexpected readiness timeout') }
  const result = await f.restart()
  assert.match(result.error, /SERVER_CREDENTIALS_BUSY/)
  const issue = f.invokeWorkspace('published-host-issue', f.owner.account, f.owner.deviceId)
  assert.match(issue, /SERVER_CREDENTIALS_BUSY/)
  assert.doesNotMatch(issue, /private-detail/)
  assert.equal((await f.invoke('host-sharing')).target.issue, issue)
  assert.equal(f.read('desktop-status').hostStatus, 'error')
  assert.equal(f.read('desktop-status').hostOnline, false)
  assert.equal(f.owner.enabled, true)
  f.run(`dshMaintenance.runtimeForStart = () => ({ cli: 'mock' })
    spawnHostProcess = async (_port, _entry, mode, options) => {
      if (!options?.dsh) throw new Error('unexpected fallback')
      return { mode, error: 'locked', code: 'SERVER_CREDENTIALS_BUSY' }
    }`)
  assert.equal((await f.restart()).code, 'SERVER_CREDENTIALS_BUSY')
})

test('Claude desktop sidebar hint is local, independent of DSH and never probes the CLI', async t => {
  const f = await desktopFixture(t)
  const hint = () => f.invokeWorkspace('host-status').claudeDesktopSetup
  assert.equal(hint(), undefined, 'a different service cannot learn which apps are installed')
  assert.equal(f.invokeWorkspace('host-status').localHostSection, undefined)
  f.run(`settingsView = null
    win.webContents.mainFrame.url = local + '/'
    prepareWorkspace(local + '/')
    writeStatus({ hostStatus: 'ready', hostDeviceId: 'here', hostMode: 'real', hostOnline: true, hostHealth: { harness: true } })`)
  assert.equal(hint(), 'off')
  const status = f.invokeWorkspace('host-status')
  assert.equal(status.localHostSection, f.run('hostSection(local, credentials.account, "here")'))
  assert.doesNotMatch(JSON.stringify(status), /"token"|"catalog"|example.invalid/)
  f.runtime.installed = false
  assert.equal(hint(), undefined)
  f.runtime.installed = true
  f.run(`currentDesktopConsent().save('text')`)
  assert.equal(hint(), 'unavailable', 'stored consent alone does not mean a live backend')
  f.run(`process.env.DSH_HOST_CLAUDE = '0'`)
  assert.equal(hint(), undefined)
  assert.equal(f.probes.length, 0)
  assert.equal(f.prompts.length, 0)
  assert.equal(f.children.length, 1)
})

test('Claude desktop sidebar matches the connected local backend and its current grant', async t => {
  const f = await desktopFixture(t)
  f.answer = 1
  await f.set(true)
  const hint = () => f.invokeWorkspace('host-status').claudeDesktopSetup
  f.run(`settingsView = null
    win.webContents.mainFrame.url = local + '/'
    prepareWorkspace(local + '/')
    writeStatus({ hostStatus: 'ready', hostDeviceId: 'here', hostMode: 'real', hostOnline: true,
      hostHealth: { acp: { availableBackends: ['claude'], claudeDesktopMode: 'text' } } })`)
  assert.equal(hint(), 'enabled')
  f.run(`state.hostHealth.acp.claudeDesktopMode = 'read'`)
  assert.equal(hint(), 'enabled')
  f.run(`state.hostHealth.acp.availableBackends = []`)
  assert.equal(hint(), 'unavailable')
  f.run(`state.hostOnline = false`)
  assert.equal(hint(), undefined)
  f.run(`state.hostOnline = true; win.webContents.mainFrame.url = 'https://elsewhere.invalid/'`)
  assert.equal(hint(), undefined)
})

test('Claude desktop controls in computer details are scoped to the local computer, login and page', async t => {
  const { createHash } = require('node:crypto')
  const route = (...identity) => 'hosts/' + createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  for (const published of [false, true]) {
    const f = await desktopFixture(t, 'text', { published })
    const endpoint = published ? remote : local
    const account = published ? f.owner.account : f.old.account
    const id = published ? f.owner.deviceId : 'here'
    f.context.directory = { endpoint, account, hosts: [id, 'other'].map(deviceId => ({ deviceId, name: 'Same name' })) }
    f.run(`managerConnection = directory.endpoint
      managerOpenedFromLocal = ${!published}
      workspaceHostDirectory = async () => directory
      writeStatus({ hostDeviceId: directory.hosts[0].deviceId })`)
    const overview = f.access().token
    for (const section of [route(endpoint, account, 'other'), route(endpoint, 'other', id), route('https://other.invalid', account, id)]) {
      f.select(section)
      assert.equal(f.access(), null)
      await assert.rejects(f.set(true, overview), /变化/)
    }
    const here = route(endpoint, account, id)
    f.select(here)
    const snapshot = await f.invoke('managed-hosts')
    assert.equal(snapshot.thisHostId, id)
    assert.equal(snapshot.hosts[0].section, here)
    const detail = f.access().token
    assert.notEqual(detail, overview)
    await assert.rejects(f.set(true, overview), /变化/)
    assert.equal(f.prompts.length, 0)
    f.answer = 1
    assert.equal(await f.set(true, detail), true)
    assert.equal(f.env().XW_CLAUDE_DESKTOP, 'text')
    f.run(`writeStatus({ hostDeviceId: ${JSON.stringify(id)} })`)
    f.children.at(-1).emit('message', { type: 'xw-claude-catalog', count: 2 })
    assert.equal(f.access().catalog.count, 2)
    f.context.confirm = () => { f.select('hosts'); f.select(here); return { response: 1 } }
    f.run('dialog.showMessageBox = confirm')
    await assert.rejects(f.set(false), /变化/)
    assert.equal(f.access().enabled, true)
    f.context.confirm = () => { f.context.directory.hosts.shift(); return { response: 1 } }
    f.run('dialog.showMessageBox = confirm')
    await assert.rejects(f.set(false), /变化/)
    assert.equal(f.children.length, 2)
    f.run(`managerConnection = 'https://other.invalid'`)
    assert.equal(f.access(), null)
  }
})

test('Claude desktop scan results are limited to the live grant and trusted settings', async t => {
  const f = await desktopFixture(t)
  const report = (child, count, reason) => child.emit('message', { type: 'xw-claude-catalog', count, reason, title: 'private', cwd: '/secret' })
  const first = f.children.at(-1)
  report(first, 3)
  assert.equal(f.access().catalog, undefined)
  f.answer = 1
  await f.set(true)
  const child = f.children.at(-1)
  report(first, 3)
  report(child, -1, 'history')
  report(child, 0, '/private/path')
  report(child, 3, '/private/path')
  report(child, 1.5)
  assert.equal(f.access().catalog, undefined)
  const token = f.access().token
  f.run(`currentDesktopConsent().save('')`)
  report(child, 1)
  f.run(`currentDesktopConsent().save('text')`)
  assert.equal(f.access().catalog, undefined)
  for (const reason of ['history', 'pending']) {
    report(child, 0, reason)
    assert.deepEqual({ ...f.access().catalog }, { count: 0, reason })
  }
  report(child, 2)
  assert.equal(JSON.stringify(f.access().catalog), '{"count":2}')
  assert.equal(f.access().token, token, 'a scan does not change an outstanding confirmation')
  f.run(`currentDesktopConsent().save('read')`)
  assert.equal(f.access().catalog, undefined)
  f.run(`currentDesktopConsent().save('text')`)
  assert.doesNotMatch(JSON.stringify(f.invokeWorkspace('host-status')), /"catalog"|private|secret/)
  await f.set(false)
  report(child, 2)
  assert.equal(f.access().catalog, undefined)
})

test('after local confirmation only the active ACP grant can request a final Desktop index check', async t => {
  const f = await desktopFixture(t, 'acp')
  f.answer = 1
  await f.set(true)
  const id = '1956133e-6d32-4a54-961e-56c74db9eb05'
  const cwd = path.join(f.profile, 'test-worktree')
  const child = f.children.at(-1)
  const issue = () => child.emit('message', { type: 'xw-claude-idle', id, cwd, receipt: 'one-use' })
  const request = project => f.invokeWorkspace('resume-claude', 'here', id, project, 'one-use')
  f.run(`settingsView = null; win.isFocused = () => true
    win.webContents.mainFrame.url = local + '/'
    prepareWorkspace(local + '/')
    writeStatus({ hostStatus: 'ready', hostDeviceId: 'here', hostMode: 'real', hostOnline: true })`)
  const launches = []
  f.runtime.resume = (nativeId, directory, current, options) => {
    assert.ok(current())
    launches.push([nativeId, directory, options.checkDesktopIndex])
  }
  issue()
  await assert.rejects(request(f.profile), /无法确认/)
  assert.equal(await request(cwd), true)
  assert.deepEqual(launches, [[id, cwd, true]])
  issue()
  const pending = request(cwd)
  f.run(`currentDesktopConsent().save('')`)
  await assert.rejects(pending, /状态已变化/)
  assert.equal(launches.length, 1)
})

test('loopback Claude uses the available desktop mode without granting LAN or publication access', async t => {
  for (const mode of ['read', 'text', 'acp']) {
    const f = await desktopFixture(t, mode, { loopback: true, platform: 'win32' })
    assert.equal(f.env().XW_CLAUDE_DESKTOP, mode)
    assert.equal(f.access().mode, mode)
    assert.equal(f.access().automatic, true)
    assert.equal(f.access().busy, false)
    assert.equal(f.access().canRequestText, mode === 'read' ? true : undefined)
    assert.equal(f.prompts.length, 0)
    assert.equal(fs.existsSync(path.join(f.profile, 'host', 'claude-desktop-consent.json')), false)
    assert.equal(f.env().DSH_HOST_CLAUDE_COMMAND, mode === 'acp' ? 'adapter.cjs' : undefined)
    assert.equal(f.env().CLAUDE_CODE_EXECUTABLE, mode === 'read' ? undefined : f.runtime.binary)
    f.children.at(-1).emit('message', { type: 'xw-claude-catalog', count: 3 })
    assert.equal(f.access().catalog.count, 3)
    f.run("state.bindAddress = '0.0.0.0'")
    await f.restart()
    assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
    assert.equal(f.access().enabled, false)
  }
  const published = await desktopFixture(t, 'text', { loopback: true, published: true })
  assert.equal(published.env().XW_CLAUDE_DESKTOP, '')
  assert.deepEqual(published.probes, [])
})

test('loopback Claude honors persistent opt-out, explicit read mode and locally scoped text upgrades', async t => {
  const f = await desktopFixture(t, 'read', { loopback: true })
  f.answer = 1
  await f.set(false)
  assert.match(f.prompts.at(-1).message, /停用本机/)
  await f.restart()
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  assert.equal(f.access().enabled, false)
  await f.set(true)
  assert.equal(f.access().automatic, undefined)
  f.runtime.mode = 'text'
  const count = f.probes.length
  await f.restart()
  assert.equal(f.probes.length, count)
  assert.equal(f.access().mode, 'read')
  await f.set('text')
  assert.equal(f.access().mode, 'text')
  assert.match(f.prompts.at(-1).detail, /远程共享需要另行确认/)
  const record = f.read('host/claude-desktop-consent')
  assert.notEqual(record.scope, f.run('currentDesktopConsent().scope'), 'older releases must not recognize a local-only grant')
  f.run("state.bindAddress = '192.168.1.4'")
  await f.restart()
  assert.equal(f.access().enabled, false)
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
})

test('a pre-existing read grant still limits the loopback Host after an upgrade', async t => {
  const f = await desktopFixture(t, 'read')
  f.answer = 1
  await f.set(true)
  const count = f.probes.length
  f.run("state.bindAddress = '127.0.0.1'")
  f.runtime.mode = 'acp'
  await f.restart()
  assert.equal(f.probes.length, count)
  assert.equal(f.access().automatic, undefined)
  assert.equal(f.env().XW_CLAUDE_DESKTOP, 'read')
})

test('loopback defaults fail closed on invalid consent, a changed binding or disabled Claude', async t => {
  const f = await desktopFixture(t, 'text', { loopback: true })
  f.runtime.beforeProbe = () => f.run("state.bindAddress = '0.0.0.0'")
  await f.restart()
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  f.run("state.bindAddress = '127.0.0.1'")
  f.runtime.beforeProbe = undefined
  const file = path.join(f.profile, 'host', 'claude-desktop-consent.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  for (const value of ['{', '{"mode":"text","scope":"another"}']) {
    fs.writeFileSync(file, value)
    await f.restart()
    assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  }
  const disabled = await desktopFixture(t, 'text', { loopback: true, disabled: true })
  assert.equal(disabled.env().XW_CLAUDE_DESKTOP, '')
  assert.deepEqual(disabled.probes, [])
})

test('LAN Claude desktop starts off and only the current manager can confirm a scoped Host restart', async t => {
  const f = await desktopFixture(t)
  const before = f.env()
  const { token } = f.access()
  assert.equal(f.access().enabled, false)
  assert.equal(before.XW_CLAUDE_DESKTOP, '')
  assert.equal(before.DSH_HOST_CLAUDE, '0')
  await assert.rejects(f.invokeWorkspace('set-claude-desktop', true, token), /仅本机设置/)
  await assert.rejects(f.set(true, 'stale'), /变化/)
  await assert.rejects(f.set('true'), /变化/)
  await assert.rejects(f.set(false), /变化/)
  f.select('hosts-join')
  await assert.rejects(f.set(true), /变化/)
  f.select('hosts')
  assert.deepEqual(f.probes, [])
  assert.equal(await f.set(true), false)
  const [prompt] = f.prompts
  assert.equal(prompt.buttons[prompt.defaultId], '取消')
  assert.equal(prompt.cancelId, prompt.defaultId)
  for (const text of [local, f.old.account, 'Claude-3p', 'Code 项目历史', '普通聊天', '文字续聊', '不能使用工具', '重启', '中断']) {
    assert.ok(prompt.detail.includes(text), text)
  }
  assert.doesNotMatch(prompt.detail, /unrelated|unvalidated/)
  assert.equal(f.children.length, 1)
  assert.equal(f.access().enabled, false)
  f.answer = 1
  assert.equal(await f.set(true), true)
  assert.deepEqual(f.stops, ['host'])
  const env = f.env()
  for (const key of ['DSH_SERVER_URL', 'DSH_SERVER_ACCOUNT', 'DSH_SERVER_PASSWORD', 'DSH_HOST_DATA_DIR', 'XW_DESKTOP_HOST']) {
    assert.equal(env[key], before[key])
  }
  assert.equal(env.XW_CLAUDE_DESKTOP, 'text')
  assert.equal(env.DSH_HOST_CLAUDE, '1')
  assert.equal(env.CLAUDE_CODE_EXECUTABLE, f.runtime.binary)
  assert.equal(Object.keys(env).some(key => /^DSH_(HOST_CLAUDE_|CLAUDE_ACP)/.test(key)), false)
  assert.equal(f.access().mode, 'text')
  assert.doesNotMatch(JSON.stringify(f.access()), /CLI directory|binary|account|scope|installed|dataDir/)
  const file = path.join(env.DSH_HOST_DATA_DIR, 'claude-desktop-consent.json')
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /example.invalid|CLI directory|password/)
  assert.equal(fs.existsSync(path.join(f.profile, 'host-sharing.bin')), false)
  await assert.rejects(f.set(false, token), /变化/)
  f.answer = 0
  assert.equal(await f.set(false), false)
  assert.equal(f.access().mode, 'text')
  f.answer = 1
  const count = f.probes.length
  assert.equal(await f.set(false), true)
  assert.equal(f.probes.length, count)
  assert.equal(f.access().enabled, false)
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  assert.equal(f.env().DSH_HOST_CLAUDE, '0')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mode, '')
  assert.deepEqual(f.stops, ['host', 'host'])
  assert.equal(f.read('network').port, 8080)
  assert.equal(f.read('credentials').account, f.old.account)
})

test('Claude read access upgrades to text with one explicit confirmation and a single Host restart', async t => {
  const f = await desktopFixture(t, 'read', { platform: 'win32' })
  f.answer = 1
  await assert.rejects(f.set('text'), /变化/)
  await f.set(true)
  const { token, canRequestText } = f.access()
  assert.equal(canRequestText, true)
  const count = f.children.length
  await assert.rejects(f.invokeWorkspace('set-claude-desktop', 'text', token), /仅本机设置/)
  await assert.rejects(f.set('text', 'stale'), /变化/)
  await assert.rejects(f.set('text'), /仍可查看/)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.children.length, count)
  f.runtime.mode = 'text'
  f.context.resolveClaudeAdapter = () => 'installed-after-read.cjs'
  f.answer = 0
  assert.equal(await f.set('text'), false)
  const confirmation = f.prompts.at(-1)
  assert.equal(confirmation.buttons[confirmation.defaultId], '取消')
  assert.match(confirmation.message, /发送文字/)
  assert.match(confirmation.detail, /可文字续聊，不能使用工具/)
  assert.equal(f.access().mode, 'read')
  assert.equal(f.children.length, count)
  f.answer = 1
  assert.equal(await f.set('text', token), true)
  assert.equal(f.children.length, count + 1)
  assert.equal(f.access().mode, 'text')
  assert.equal(f.access().canRequestText, undefined)
  assert.equal(f.env().CLAUDE_CODE_EXECUTABLE, f.runtime.binary)
  assert.equal(f.env().DSH_HOST_CLAUDE_COMMAND, undefined)
  assert.ok(f.probes.every(adapter => !adapter))
  await assert.rejects(f.set('text'), /变化/)
  await f.restart()
  assert.equal(f.access().mode, 'text')
})

test('Claude desktop read access never upgrades to a CLI or adapter without fresh consent', async t => {
  const f = await desktopFixture(t, 'read')
  f.answer = 1
  await f.set(true)
  assert.match(f.prompts[0].detail, /仅可查看/)
  assert.equal(f.env().XW_CLAUDE_DESKTOP, 'read')
  assert.equal(f.env().DSH_HOST_CLAUDE, '1')
  assert.equal('CLAUDE_CODE_EXECUTABLE' in f.env(), false)
  assert.equal('DSH_HOST_CLAUDE_COMMAND' in f.env(), false)
  const readProbes = f.probes.length
  await f.restart()
  assert.equal(f.access().mode, 'read')
  for (const installed of ['text', 'acp']) {
    f.runtime.mode = installed
    await f.restart()
    assert.equal(f.env().XW_CLAUDE_DESKTOP, 'read')
    assert.equal(f.env().DSH_HOST_CLAUDE, '1')
    assert.equal('DSH_HOST_CLAUDE_COMMAND' in f.env(), false)
    assert.equal('CLAUDE_CODE_EXECUTABLE' in f.env(), false)
    assert.equal(f.access().enabled, true)
    assert.equal(f.access().mode, 'read')
  }
  assert.equal(f.probes.length, readProbes, 'restoring a read grant must not run a CLI')
  await f.set(false)
  await f.set(true)
  assert.match(f.prompts.at(-1).detail, /使用工具执行任务/)
  assert.equal(f.access().mode, 'acp')
  assert.equal(f.env().XW_CLAUDE_DESKTOP, 'acp')
  assert.equal(f.env().DSH_HOST_CLAUDE_COMMAND, 'adapter.cjs')
  assert.equal(f.env().DSH_HOST_CLAUDE_NODE, path.join(f.profile, 'node'))
  assert.equal(f.probes.at(-1), true)
  f.run(`process.env.DSH_HOST_CLAUDE = '0'`)
  const count = f.probes.length
  await f.restart()
  assert.equal(f.probes.length, count)
  assert.equal(f.env().DSH_HOST_CLAUDE, '0')
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
})

test('a later ACP installation cannot replace an authorized text-only CLI', async t => {
  const f = await desktopFixture(t)
  f.answer = 1
  await f.set(true)
  f.context.resolveClaudeAdapter = () => 'adapter.cjs'
  await f.restart()
  assert.equal(f.probes.at(-1), false)
  assert.equal(f.access().mode, 'text')
  assert.equal(f.env().CLAUDE_CODE_EXECUTABLE, f.runtime.binary)
  assert.equal('DSH_HOST_CLAUDE_COMMAND' in f.env(), false)
})

test('Claude desktop shows the actual Host fallback and drops unusable adapter overrides', async t => {
  const f = await desktopFixture(t, 'acp')
  f.answer = 1
  f.context.fetch = async () => ({ json: async () => ({ status: 'ready', online: true,
    backends: [{ backend: 'claude' }], acp: { availableBackends: ['claude'], claudeDesktopMode: 'read' } }) })
  assert.equal(await f.set(true), true)
  assert.equal(f.access().mode, 'read')
  await f.set(false)
  f.runtime.mode = 'read'
  f.runtime.binary = ''
  f.context.resolveClaudeAdapter = () => 'adapter.cjs'
  await f.set(true)
  assert.equal(f.env().XW_CLAUDE_DESKTOP, 'read')
  assert.equal('DSH_HOST_CLAUDE_COMMAND' in f.env(), false)
  assert.equal(f.access().mode, 'read')
})

test('Claude desktop grants cannot transfer across local logins, publication bindings or data directories', async t => {
  const f = await desktopFixture(t, 'text', { published: true })
  f.answer = 1
  await f.set(true)
  assert.ok(f.prompts[0].detail.includes(remote) && f.prompts[0].detail.includes(f.owner.account))
  assert.ok(!f.prompts[0].detail.includes(f.old.account))
  assert.equal(f.env().DSH_HOST_DATA_DIR, f.owner.dataDir)
  assert.equal(f.env().DSH_SERVER_ACCOUNT, '')
  const filename = 'claude-desktop-consent.json'
  const copy = path.join(f.profile, 'copy')
  fs.mkdirSync(copy)
  fs.copyFileSync(path.join(f.owner.dataDir, filename), path.join(copy, filename))
  for (const [key, other] of Object.entries({ endpoint: 'https://other.invalid', account: 'other', id: 'new', deviceId: 'fresh', dataDir: copy })) {
    const previous = f.owner[key]
    f.owner[key] = other
    await f.restart()
    assert.equal(f.env().XW_CLAUDE_DESKTOP, '', key)
    f.owner[key] = previous
  }
  f.owner.enabled = false
  assert.equal(f.access(), null)
  f.run('publication = null')
  await f.restart()
  assert.equal(f.access().enabled, false)
  await f.set(true)
  f.run(`credentials.storeAccount = credentials.account; credentials.account = 'new@example.invalid'`)
  await f.restart()
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  assert.equal(f.access().enabled, false)
})

test('Claude desktop rejects stale confirmations and unavailable or incompatible runtimes', async t => {
  for (const mutate of ["credentials.account = 'other'", 'managerConnection = local', 'manager.mainFrame.detached = true', 'settingsView = null',
    "setManagerSection('join'); setManagerSection('hosts')", 'hostProc = null']) {
    const f = await desktopFixture(t)
    f.context.confirm = () => { f.run(mutate); return { response: 1 } }
    f.run('dialog.showMessageBox = confirm')
    await assert.rejects(f.set(true), /变化|仅本机设置/)
    assert.equal(f.children.length, 1)
    assert.equal(fs.existsSync(path.join(f.profile, 'host', 'claude-desktop-consent.json')), false)
  }
  for (const options of [{ platform: 'linux' }, { disabled: true }, { legacy: true }]) {
    const f = await desktopFixture(t, 'text', options)
    assert.equal(f.access(), null)
    await assert.rejects(f.set(true), /变化/)
    assert.deepEqual(f.probes, [])
    assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  }
  const f = await desktopFixture(t)
  f.runtime.installed = false
  await assert.rejects(f.set(true), /未检测/)
  f.runtime.installed = true
  f.runtime.binary = 'relative'
  await assert.rejects(f.set(true), /未检测/)
  assert.deepEqual(f.prompts, [])
})

test('Claude desktop fails closed if consent or the owning server changes during detection', async t => {
  const f = await desktopFixture(t, 'acp')
  f.answer = 1
  await f.set(true)
  const file = path.join(f.env().DSH_HOST_DATA_DIR, 'claude-desktop-consent.json')
  const valid = fs.readFileSync(file)
  f.runtime.beforeProbe = () => fs.writeFileSync(file, '{')
  assert.equal((await f.restart()).mode, 'real')
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
  assert.equal(f.env().DSH_HOST_CLAUDE_COMMAND, 'adapter.cjs')
  assert.equal(f.access().enabled, false)
  const count = f.children.length
  fs.rmSync(file)
  fs.mkdirSync(file)
  f.runtime.beforeProbe = undefined
  await assert.rejects(f.set(true), /无法保存/)
  assert.equal(f.children.length, count)
  fs.rmdirSync(file)
  fs.writeFileSync(file, valid)
  f.runtime.beforeProbe = () => f.run('serverProc.exitCode = 1')
  assert.equal((await f.restart()).error, 'server stopped')
  assert.equal(f.children.length, count)
  assert.equal(f.access(), null)
})

test('Claude desktop reports live access after an unconfirmed Host exit', async t => {
  const f = await desktopFixture(t)
  f.answer = 1
  await f.set(true)
  const previous = f.children.at(-1)
  f.context.killChild = async () => {}
  await assert.rejects(f.set(false), /仍在共享/)
  assert.equal(f.access().stopping, true)
  assert.equal(f.access().enabled, true)
  assert.equal(f.access().mode, 'text')
  previous.exit(0)
  assert.equal(f.access().enabled, false)
  assert.equal(f.env().XW_CLAUDE_DESKTOP, '')
})

test('Claude desktop preload exposes the switch only in the main settings document', () => {
  const preload = fs.readFileSync(require.resolve('../preload.js'), 'utf8')
  for (const [url, main, allowed] of [['file:///fixture/server-manager.html', true, true],
    ['file:///fixture/server-manager.html', false, false], ['file:///fixture/index.html', true, false],
    [local, true, false], [remote + '/__dsh_console__/index.html', true, false]]) {
    const exposed = {}
    const ipcRenderer = Object.assign(new EventEmitter(), { sendSync: () => true, invoke: (...args) => args })
    vm.runInNewContext(preload, {
      require: () => ({ contextBridge: { exposeInMainWorld: (key, bridge) => { exposed[key] = bridge } }, ipcRenderer }),
      process: { argv: [], isMainFrame: main, platform: 'darwin' }, window: { addEventListener: noop }, location: new URL(url),
    })
    const set = exposed.desktopShell?.setClaudeDesktop
    assert.equal(Boolean(set), allowed)
    if (set) assert.deepEqual(set(true, 'opaque'), ['desktop:set-claude-desktop', true, 'opaque'])
  }
})

test('Claude desktop settings hide during guides and show the live capability until exit', async () => {
  const elements = new Map()
  const el = id => {
    if (!elements.has(id)) elements.set(id, { addEventListener: noop, setAttribute: noop })
    return elements.get(id)
  }
  const calls = []
  let access = null
  const context = vm.createContext({
    el, document: { querySelector: el }, navigator: { platform: 'Mac' }, currentSection: 'hosts', run: action => action(),
    bridge: { getHostSharing: async () => ({ claudeDesktop: access }), setClaudeDesktop: (...args) => calls.push(args) },
  })
  vm.runInContext(fs.readFileSync(require.resolve('../src/host-management.js'), 'utf8'), context)
  const row = el('claude-desktop')
  const button = el('toggle-claude-desktop')
  const status = el('claude-desktop-status')
  await context.refreshSharing()
  assert.equal(row.hidden, true)
  access = { enabled: false, mode: '', token: 'current' }
  for (const section of ['join', 'hosts-join', 'invite', 'hosts/id']) {
    context.currentSection = section
    await context.refreshSharing()
    assert.equal(row.hidden, true)
  }
  context.currentSection = 'hosts'
  await context.refreshSharing()
  assert.equal(row.hidden, false)
  assert.equal(button.textContent, '启用')
  await button.onclick()
  assert.deepEqual(calls, [[true, 'current']])
  assert.equal(button.textContent, '启用', 'a cancelled dialog never toggles optimistically')
  const detail = el('claude-desktop-detail')
  assert.match(detail.textContent, /启用后.*本地 Code/)
  const upgrade = el('enable-claude-text')
  assert.equal(upgrade.hidden, true)
  access = { enabled: true, mode: 'read', token: 'readonly', canRequestText: true, busy: false }
  await context.refreshSharing()
  assert.equal(upgrade.hidden, false)
  assert.equal(upgrade.disabled, false)
  await upgrade.onclick()
  assert.deepEqual(calls.pop(), ['text', 'readonly'])
  assert.equal(status.textContent, '仅查看', 'cancellation does not change the displayed permission')
  for (const [mode, label] of Object.entries({ read: '仅查看', text: '可文字续聊', acp: '可使用工具' })) {
    access = { enabled: true, mode, token: 'next' }
    await context.refreshSharing()
    assert.equal(button.textContent, '停用')
    assert.equal(upgrade.hidden, true)
    assert.equal(status.textContent, label)
  }
  assert.match(detail.textContent, /等待核对/)
  for (const [reason, expected] of Object.entries({ empty: /未找到本机记录/, unreadable: /文件访问权限/,
    identity: /会话编号/, excluded: /已归档/, project: /原项目/, history: /本机历史/, mismatch: /不符/, conflict: /冲突/,
    pending: /导入或回退.*Claude.*刷新/ })) {
    access.catalog = { count: 0, reason }
    await context.refreshSharing()
    assert.match(detail.textContent, expected)
  }
  access.catalog = { count: 2 }
  await context.refreshSharing()
  assert.match(detail.textContent, /已找到 2 条本机 Code 会话/)
  await button.onclick()
  assert.deepEqual(calls.at(-1), [false, 'next'])
  const here = 'hosts/' + 'a'.repeat(64)
  context.currentSection = here
  vm.runInContext(`hostDetailsRoute = currentSection
    hostDirectory = { thisHostId: 'local', activeHostId: 'other', hosts: [{ section: currentSection, deviceId: 'local' }] }`, context)
  await context.refreshSharing()
  assert.equal(row.hidden, true, 'the overview result cannot be reused for a detail page')
  access.section = here
  await context.refreshSharing()
  assert.equal(row.hidden, false)
  assert.match(detail.textContent, /已找到 2 条/)
  vm.runInContext(`hostDirectory.hosts[0].deviceId = 'other'`, context)
  await context.refreshSharing()
  assert.equal(row.hidden, true, 'the active remote computer is not this computer')
  assert.equal(detail.textContent, '')
  await button.onclick()
  assert.equal(calls.length, 2)
  vm.runInContext(`hostDetailsRoute = hostDirectory = null`, context)
  context.currentSection = access.section = 'hosts'
  access.stopping = access.busy = true
  await context.refreshSharing()
  assert.match(status.textContent, /可使用工具.*重启.*停用/)
  assert.equal(detail.textContent, '')
  assert.equal(button.disabled, true)
  access = { enabled: false, mode: '', catalog: { count: 2 } }
  await context.refreshSharing()
  assert.doesNotMatch(detail.textContent, /2 条/)
  access = null
  await context.refreshSharing()
  assert.equal(detail.textContent, '')
})

test('Codex terminal defaults to loopback only and preserves opt-outs across unrelated saves', async t => {
  const f = serviceFixture(t)
  let started = 0
  f.startCodex = () => { started++; return { running: true, command: 'codex resume', stop: noop } }
  const info = () => f.invoke('server-info')
  const save = config => f.invoke('server-configure', { port: 8080, ...config })
  assert.equal(info().network.sharedCodex, true)
  assert.equal(info().sharedCodexAutomatic, true)
  await save()
  assert.equal(started, 1)
  assert.equal(info().sharedTerminal, 'codex resume')
  assert.equal(f.read('network').sharedCodex, undefined, 'no implicit opt-in on disk')
  await save({ enabled: true, address: '0.0.0.0' })
  assert.equal(info().network.sharedCodex, false)
  assert.equal(info().sharedTerminal, undefined)
  assert.equal(started, 1)
  await save({ sharedCodex: false })
  await save({ port: 8081 })
  assert.equal(started, 1)
  assert.equal(info().sharedCodexAutomatic, false)
  assert.equal(f.read('network').sharedCodex, false)
  await save({ sharedCodex: true })
  assert.equal(started, 2)
  assert.equal(f.read('network').sharedCodex, true)
})

test('automatic Codex terminal failures leave ordinary Host continuation available', async t => {
  const f = await desktopFixture(t, 'read', { loopback: true })
  const launch = () => f.run('ensureSharedCodex(readNetworkConfig(), new AbortController().signal)')
  f.startCodex = () => { throw new Error('unsupported CLI') }
  await launch()
  await f.restart()
  assert.equal(f.invoke('server-info').sharedCodexUnavailable, true)
  assert.equal(f.env().XW_CODE_CODEX_ENDPOINT, undefined)
  assert.equal(f.env().XW_CODE_CODEX_TOKEN_FILE, undefined)
  assert.notEqual(f.env().DSH_HOST_CODEX, '0')
  await assert.rejects(f.run('ensureSharedCodex({sharedCodex:true}, new AbortController().signal)'), /unsupported CLI/)
  await f.run('stopSharedCodex()')
  f.startCodex = () => ({ running: true, endpoint: 'ws://127.0.0.1:18081', tokenFile: 'private-token-file', stop: noop })
  await launch()
  await f.restart()
  assert.equal(f.env().XW_CODE_CODEX_ENDPOINT, 'ws://127.0.0.1:18081')
  assert.equal(f.env().XW_CODE_CODEX_TOKEN_FILE, 'private-token-file')
  assert.equal(f.invoke('server-info').sharedCodexUnavailable, false)
})

test('Host retry rediscovers an updated Codex after exit and ignores a late close from the old server', async t => {
  for (const delayed of [false, true]) {
    const f = await desktopFixture(t, 'read', { loopback: true })
    const launches = []
    f.startCodex = ({ binary, onExit }) => {
      const handle = { binary, running: true, command: binary + ' resume', onExit,
        endpoint: 'ws://127.0.0.1:' + (18081 + launches.length), tokenFile: binary + '-token', stop: noop }
      launches.push(handle)
      return handle
    }
    const info = () => f.invoke('server-info')
    await f.invoke('host-retry')
    const old = launches[0]
    f.codexBinary = 'updated-codex'
    await f.invoke('host-retry')
    assert.equal(launches.length, 1, 'do not interrupt a running terminal')
    old.running = false
    if (!delayed) {
      old.onExit()
      assert.equal(info().sharedCodexUnavailable, true)
    }
    await f.invoke('host-retry')
    assert.deepEqual(launches.map(handle => handle.binary), ['mock', 'updated-codex'])
    if (delayed) old.onExit()
    assert.equal(info().sharedCodexUnavailable, false)
    assert.equal(info().sharedTerminal, 'updated-codex resume')
    assert.equal(info().error, '')
    assert.equal(f.env().XW_CODE_CODEX_ENDPOINT, launches[1].endpoint)
    assert.equal(f.env().XW_CODE_CODEX_TOKEN_FILE, launches[1].tokenFile)
  }
})

test('a Codex exit before the listener is adopted allows automatic fallback but rejects explicit startup', async t => {
  const f = await desktopFixture(t, 'read', { loopback: true })
  f.startCodex = ({ onExit }) => {
    onExit()
    return { running: false, stop: noop }
  }
  await f.invoke('host-retry')
  assert.equal(f.invoke('server-info').sharedCodexUnavailable, true)
  assert.equal(f.env().XW_CODE_CODEX_ENDPOINT, undefined)
  await assert.rejects(f.run('ensureSharedCodex({sharedCodex:true}, new AbortController().signal)'), /启动时已退出/)
})

test('automatic Codex terminal respects an external runtime, disabled agents and publication', async t => {
  for (const setup of ["process.env.DSH_HOST_CODEX = '0'", "process.env.XW_CODE_CODEX_ENDPOINT = 'ws://127.0.0.1:1'",
    "process.env.DSH_DESKTOP_DISABLE_EMBEDDED_HOST = '1'", 'publication = { enabled: true }']) {
    const f = serviceFixture(t)
    let launches = 0
    f.startCodex = () => { launches++ }
    f.run("state.bindAddress = '127.0.0.1'")
    f.run(setup)
    await f.run('ensureSharedCodex(readNetworkConfig(), new AbortController().signal)')
    assert.equal(launches, 0, setup)
  }
})

test('an unexpected shared exit while Codex starts rolls back before launching the candidate Host', async t => {
  const f = serviceFixture(t)
  const hosts = []
  f.context.startHost = () => hosts.push(f.run('state.webPort'))
  let disposed = false
  f.startCodex = () => {
    if (f.run('state.webPort') === 9000) f.children[0].exit(null, 'SIGKILL')
    return { running: true, stop() { disposed = true } }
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

test('use this computer opens a private desktop page even when sharing is offline, paused or locked', async t => {
  for (const changed of ['offline', 'paused', 'locked', 'stopped-lan']) {
    const f = fixture(t)
    await assert.rejects(f.invokeWorkspace('open-this-computer'), /首页/)
    f.run(`settingsView = null
      win.webContents.mainFrame.url = homeUrl
      win.webContents.getURL = () => win.webContents.mainFrame.url
      prepareWorkspace(homeUrl)
      publication = {endpoint:origin, enabled:true, account:'owner', deviceId:'this-device'}
      serverProc = webProc = null
      writeStatus({phase:'stopped',url:'',hostOnline:false})`)
    if (changed === 'paused') f.run('publication.enabled = false')
    if (changed === 'locked') f.run("publication = null; sharingError = 'locked'")
    if (changed === 'stopped-lan') f.run('publication = null; pendingNetwork = {enabled:true}')
    await f.invokeWorkspace('open-this-computer')
    assert.deepEqual(f.loads, [f.run('homeUrl') + '?local'])
    assert.equal(f.read('resume').destination, 'direct')
    assert.equal(f.run('serverProc || webProc'), null)
    assert.equal(f.run('publication?.enabled'), changed === 'offline' ? true : changed === 'paused' ? false : undefined)
    assert.equal(f.invokeWorkspace('take-workspace-computer', 'owner'), undefined)
  }
})

function enterDirectPage(f) {
  f.run(`win.webContents.mainFrame.url = directUrl
    win.webContents.getURL = () => win.webContents.mainFrame.url
    prepareWorkspace(directUrl)
    managerConnection = ''
    managerOpenedFromLocal = false`)
}

test('offline publication keeps the same local Host, checks the bundled frame and reconnects without credentials', async t => {
  const f = await desktopFixture(t, 'read', { published: true })
  const sent = []
  const received = []
  const process = f.children.at(-1)
  process.connected = true
  process.send = (message, done) => {
    sent.push(message)
    if (message.type === 'xw-local-open') process.emit('message', { type: 'xw-local-ready', id: message.id })
    done()
  }
  f.context.receive = (...args) => received.push(args)
  f.run(`win.webContents.mainFrame.send = receive
    writeStatus({hostDeviceId:'host-1',hostStatus:'ready',hostOnline:false,
      hostHealth:{localIpc:true},hostBackends:[{backend:'claude',installed:true},{backend:'absent',installed:false}]})`)
  await assert.rejects(f.invokeWorkspace('local-describe'), /本机工作区/)
  await assert.rejects(f.invokeWorkspace('local-open'), /断开/)
  await assert.rejects(f.invoke('local-open'), /断开/)
  assert.equal(sent.length, 0)
  enterDirectPage(f)
  assert.equal((await f.invokeWorkspace('local-describe')).online, true)
  const id = await f.invokeWorkspace('local-open')
  const status = f.invoke('host-sharing')
  assert.equal(status.localHost.current, true)
  assert.equal(status.localHost.status, 'ready')
  assert.deepEqual([...status.localHost.backends], ['claude'])
  assert.equal(status.target.online, false)
  assert.equal(status.target.enabled, true)
  assert.equal(status.claudeDesktop.localOnly, false)
  assert.equal(f.invokeWorkspace('host-status').hostDeviceId, 'local-desktop')
  assert.equal(f.invokeWorkspace('host-status').claudeDesktopSetup, 'off')
  assert.equal(f.children.length, 1)
  assert.equal(f.env().XW_DESKTOP_LOCAL_IPC, '1')
  assert.equal(f.env().XW_DESKTOP_LOCAL_ONLY, '0')
  f.run('writeStatus({hostOnline:true})')
  assert.equal(f.invoke('host-sharing').target.online, true)
  await f.invokeWorkspace('local-send', id, new Uint8Array([1,2]))
  assert.equal(sent.at(-1).data, 'AQI=')
  assert.throws(() => f.invoke('local-send', id, new Uint8Array([3])), /断开/)
  f.run("win.webContents.mainFrame.url = origin + '/__dsh_console__/index.html'")
  assert.throws(() => f.invokeWorkspace('local-send', id, new Uint8Array([3])), /断开/)
  process.emit('message', { type: 'xw-local-data', id, data: 'AQI=' })
  assert.deepEqual(received, [])
  enterDirectPage(f)
  const next = await f.invokeWorkspace('local-open')
  assert.notEqual(next, id)
  assert.throws(() => f.invokeWorkspace('local-send', id, new Uint8Array([3])), /断开/)
  process.emit('message', { type: 'xw-local-data', id: next, data: 'AQI=wrong' })
  assert.equal(f.invoke('host-sharing').localHost.current, false)
  assert.equal(received.at(-1).length, 2, 'malformed data closes the channel without forwarding any bytes')
})

test('cancel leaves the Host alone, stopping sharing keeps local history and starts an isolated Host without a grant', async t => {
  const f = await desktopFixture(t, 'read', { published: true })
  enterDirectPage(f)
  const history = path.join(f.profile, 'local-history')
  fs.writeFileSync(history, 'synthetic session')
  f.run('sharing = { pause() {} }')
  f.context.fetch = async () => ({ json: async () => ({ status: 'ready', localIpc: true, online: false,
    hostDeviceId: 'local-desktop', acp: { claudeDesktopMode: 'read', availableBackends: ['claude'] } }) })
  const target = { id: f.owner.id }
  assert.equal(await f.invoke('change-host-sharing', 'stop', target), false)
  assert.equal(f.owner.enabled, true)
  assert.equal(f.stops.length, 0)
  f.answer = 1
  assert.equal(await f.invoke('change-host-sharing', 'stop', target), true)
  assert.equal((await f.invokeWorkspace('local-describe')).online, true)
  assert.deepEqual(f.stops, ['host'])
  assert.equal(f.children.length, 2)
  assert.equal(f.owner.enabled, false)
  assert.equal(f.env().XW_DESKTOP_LOCAL_ONLY, '1')
  assert.equal(f.env().XW_DESKTOP_HOST, '0')
  assert.equal(f.env().DSH_SERVER_URL, '')
  assert.equal(f.env().DSH_SERVER_PASSWORD, '')
  assert.equal(f.env().DSH_SERVER_ACCOUNT, '')
  assert.equal(f.access().localOnly, true)
  assert.equal(f.access().mode, 'read')
  assert.equal(f.access().canRequestText, true)
  assert.equal(f.invoke('host-sharing').target.status, 'stopped')
  assert.equal(f.invoke('host-sharing').localHost.status, 'ready')
  assert.equal(fs.readFileSync(history, 'utf8'), 'synthetic session')
  assert.deepEqual(f.prompts.map(item => item.defaultId), [0, 0])
})

test('locked sharing cannot prevent local startup, expose credentials or silently enable LAN', async t => {
  const f = serviceFixture(t, { host: true })
  enterDirectPage(f)
  f.run(`serverProc = webProc = null
    sharingError = 'locked'
    startHostMonitor = () => {}
    dshMaintenance.runtimeForStart = () => null
    writeStatus({phase:'stopped', hostStatus:'stopped',hostOnline:false})`)
  f.context.fetch = async () => ({ json: async () => ({ status: 'ready', localIpc: true, online: false }) })
  const [a,b] = await Promise.all([f.invokeWorkspace('local-describe'), f.invokeWorkspace('local-describe')])
  assert.ok(a.online && b.online)
  assert.equal(f.children.length, 1)
  assert.equal(f.children[0].env.XW_DESKTOP_LOCAL_ONLY, '1')
  assert.equal(f.children[0].env.DSH_SERVER_PASSWORD, '')
  assert.equal(f.run('serverProc || webProc'), null)
  assert.equal(f.invoke('host-sharing').error, 'locked')
  assert.equal(f.invoke('host-sharing').target, null)
  assert.equal(f.run('state.hostOnline'), false)
  assert.equal(f.run('state.phase'), 'stopped')
})

test('a failed local workspace can retry from settings without navigating away from its drafts', async t => {
  const f = fixture(t)
  enterDirectPage(f)
  const messages = []
  f.context.record = (...args) => messages.push(args)
  f.run(`settingsAttached = true
    win.webContents.send = record
    publication = {enabled:false}
    writeStatus({hostStatus:'error'})
    saveResume({destination:'direct'})`)
  f.pending()
  await f.invoke('open-this-computer')
  assert.equal(f.loads.length, 0)
  assert.equal(f.draft.text, '待发送')
  assert.equal(f.prompts.length, 0)
  const retry = messages.find(([type]) => type === 'desktop:open-workspace-computer')
  assert.deepEqual({ ...retry[1] }, {endpoint:'xw-local://desktop',account:'本机',deviceId:'local-desktop',action:'connect'})
  assert.equal(f.run('publication.enabled'), false)
})

test('self-host settings do not replace the direct destination while viewing this computer', async t => {
  const f = fixture(t)
  enterDirectPage(f)
  f.run(`publication = {enabled:false}
    saveResume({destination:'direct'})
    replaceServices = async () => {}`)
  await f.invoke('server-configure', { enabled:false, address:'', port: 19001 })
  assert.equal(f.read('resume').destination, 'direct')
  assert.equal(f.run('managerOpenedFromLocal'), false)
  assert.equal(f.run('managerConnection'), '')
})

test('a revoked publication releases its terminal and the next local open does not reauthorize', async t => {
  const f = await desktopFixture(t, 'read', { published:true })
  enterDirectPage(f)
  let stopped = false
  f.context.terminal = { running:true, endpoint:'mock', stop() { stopped = true } }
  f.run('sharing = { pause() {} }; sharedCodex = terminal')
  f.children.at(-1).emit('message', { type:'xw-host-unauthorized' })
  assert.equal(stopped, true)
  assert.equal(f.owner.enabled, false)
  f.context.fetch = async () => ({ json: async () => ({ status:'ready', online:false, localIpc:true }) })
  assert.equal((await f.invokeWorkspace('local-describe')).online, true)
  assert.equal(f.env().XW_DESKTOP_LOCAL_ONLY, '1')
  assert.equal(f.env().XW_CODE_CODEX_ENDPOINT, undefined)
  assert.equal(f.invoke('host-sharing').target.enabled, false)
  assert.equal(f.prompts.length, 0)
})

test('an older pending selection cannot select a replaced, paused or different account pairing', t => {
  for (const changed of ['none', 'account', 'paused', 'replaced']) {
    const f = fixture(t)
    f.run(`publication = {endpoint:origin, enabled:true, account:'owner', deviceId:'this-device'}
      computerSelection.set({url:win.webContents.mainFrame.url,account:'owner',deviceId:'this-device'})`)
    if (changed === 'paused') f.run('publication.enabled = false')
    if (changed === 'replaced') f.run("publication.deviceId = 'replacement'")
    assert.equal(f.invokeWorkspace('take-workspace-computer', changed === 'account' ? 'different' : 'owner'),
      changed === 'none' ? 'this-device' : null)
    assert.equal(f.invokeWorkspace('take-workspace-computer', 'owner'), undefined)
  }
})

test('computer routing never resumes a paused share, overrides a damaged owner or silently enables LAN', () => {
  const { computerRoute, workspaceSelection } = require('../src/computer-access.cjs')
  const base = { network: { enabled: false } }
  assert.equal(computerRoute(base), 'private')
  assert.equal(computerRoute({ ...base, ready: true }), 'running')
  assert.equal(computerRoute({ network: { enabled: true } }), 'direct')
  assert.equal(computerRoute({ ...base, ready: true, publication: { enabled: false } }), 'direct')
  assert.equal(computerRoute({ ...base, ready: true, sharingError: 'failed' }), 'direct')
  assert.equal(computerRoute({ ...base, ready: true, publication: { enabled: true } }), 'direct')
  const selection = workspaceSelection()
  selection.set({ url: remote, account: 'owner', deviceId: 'this-device' })
  assert.equal(selection.take(local, 'owner'), null)
  assert.equal(selection.take(remote, 'owner'), undefined)
})

test('managed computer actions require an attached view, exact section, live account and online target', async t => {
  const f = fixture(t)
  f.run(`workspaceHostDirectory = async () => ({ endpoint:origin, account:'owner', hosts:[{deviceId:'mine',online:false}] })`)
  const section = f.run("hostSection(origin, 'owner', 'mine')")
  f.select(section)
  const open = (action, id = section) => f.invoke('open-managed-computer', id, action)
  await assert.rejects(open('settings'), /工作区已变化/)
  f.run('settingsAttached = true')
  await assert.rejects(open('settings', f.run("hostSection(origin, 'other', 'mine')")), /重新选择/)
  await assert.rejects(open('connect'), /未上线/)
  await assert.rejects(open('other'), /重新选择/)
  const events = []
  f.context.record = (...args) => events.push(args)
  f.run('win.webContents.send = record')
  await open('settings')
  const [, data] = events.find(([event]) => event === 'desktop:open-workspace-computer')
  assert.deepEqual({ ...data }, { endpoint:remote, account:'owner', deviceId:'mine', action:'settings' })
  assert.deepEqual(f.loads, [])
})

test('a live publication locks Codex terminal changes until paused without freezing unrelated settings', async t => {
  const f = serviceFixture(t)
  const info = () => f.invoke('server-info')
  const save = config => f.invoke('server-configure', { port: 8080, ...config })
  f.run('publication = { enabled: true }')
  await assert.rejects(save({ sharedCodex: true }), /停止共享/)
  assert.equal(f.children.length, 0, 'reject a stale settings request before restarting any service')
  await save({ port: 8081, sharedCodex: false })
  assert.equal(f.read('network').port, 8081)
  assert.equal(f.read('network').sharedCodex, undefined, 'preserve the implicit preference')
  assert.equal(info().sharedCodexPairing, 'active')

  f.run('publication.enabled = false')
  assert.equal(info().sharedCodexPairing, 'paused')
  await save({ sharedCodex: true })
  assert.equal(f.read('network').sharedCodex, true)
  assert.equal(info().sharedTerminal, undefined)
  f.startCodex = () => ({ running: true, command: 'codex resume', stop: noop })
  await f.run('publication.enabled = true; ensureSharedCodex(readNetworkConfig(), new AbortController().signal)')
  assert.equal(info().sharedTerminal, 'codex resume')
  await assert.rejects(save({ sharedCodex: false }), /停止共享/)
  await save({ port: 8082 })
  assert.equal(f.read('network').sharedCodex, true)
  assert.equal(info().sharedTerminal, 'codex resume')
  await f.run('publication.enabled = false; stopSharedCodex()')
  await save({ sharedCodex: false })
  await f.run('publication.enabled = true; ensureSharedCodex(readNetworkConfig(), new AbortController().signal)')
  assert.equal(f.read('network').sharedCodex, false)
  assert.equal(info().sharedTerminal, undefined)
})

test('Codex terminal settings explain the publication lock and preserve editable drafts while paused', () => {
  const source = fs.readFileSync(require.resolve('../src/server-manager.js'), 'utf8')
  const body = source.slice(source.indexOf('function renderCodexTerminal('), source.indexOf('function networkValues('))
  const terminal = { checked: true }
  const help = {}
  const controls = { 'shared-codex': terminal, 'shared-help': help, enabled: { checked: true } }
  const state = { el: id => controls[id], terminalEdited: true, automaticTerminal: false, savedSelection: [false, '', 8080, true] }
  const render = vm.runInNewContext(body + '\nrenderCodexTerminal', state)
  const paired = { network: { sharedCodex: false }, sharedCodexAutomatic: true, localHost: false }
  render({ ...paired, sharedCodexPairing: 'active' })
  assert.equal(terminal.disabled, true)
  assert.equal(terminal.checked, false)
  assert.equal(state.terminalEdited, false)
  assert.equal(state.savedSelection[3], false)
  assert.match(help.textContent, /停止共享/)
  render({ ...paired, sharedCodexPairing: 'paused' })
  assert.equal(terminal.disabled, false)
  assert.match(help.textContent, /恢复共享时生效/)
  state.terminalEdited = terminal.checked = true
  render({ ...paired, sharedCodexPairing: 'paused' })
  assert.equal(terminal.checked, true)
  state.terminalEdited = false
  render({ ...paired, localHost: true, network: { sharedCodex: true } })
  assert.equal(terminal.checked, false, 'an unsaved LAN selection still suppresses the loopback default')
  assert.equal(state.savedSelection[3], true)
})

test('after unpairing, local open reuses the Relay and revives the loopback Host and terminal only once', async t => {
  const f = fixture(t)
  const launches = []
  f.context.note = item => launches.push(item)
  f.run(`serverProc.exitCode = serverProc.signalCode = null
    writeStatus({bindAddress:'127.0.0.1',hostDeviceId:'',hostStatus:'stopped'})
    ensureSharedCodex = async () => note('terminal')
    startHost = async () => {
      note('host')
      hostProc = {pid: 103,exitCode:null}
      writeStatus({hostStatus:'ready',hostDeviceId:'local-agent'})
      return {mode:'real'}
    }`)
  await f.invoke('open-this-computer')
  assert.deepEqual(f.loads, [local + '/'])
  assert.equal(f.run('serverProc.pid'), 101)
  f.run("win.webContents.mainFrame.url = local + '/'; win.webContents.getURL = () => win.webContents.mainFrame.url")
  assert.equal(f.invokeWorkspace('take-workspace-computer', f.old.account), 'local-agent')
  assert.deepEqual(launches, ['terminal', 'host'])
})

test('after unpairing a running LAN service, only explicit maintenance retries restart the Host', async t => {
  const f = fixture(t)
  const events = []
  f.context.note = item => events.push(item)
  f.run(`serverProc.exitCode = serverProc.signalCode = null
    writeStatus({bindAddress:'0.0.0.0',hostDeviceId:'',hostStatus:'stopped'})
    openServerManager = section => note(section)
    ensureSharedCodex = async () => note('preferences')
    startHost = async () => { note('host'); return {mode:'real'} }`)
  await f.invoke('open-this-computer')
  assert.deepEqual(events, [])
  assert.deepEqual(f.loads, [f.run('directUrl')])
  f.run('settingsView = {webContents:manager}')
  await f.invoke('host-retry')
  assert.deepEqual(events, ['preferences', 'host'])
})

test('the Windows desktop gives the combined Host an isolated Harness and keeps its native profile', async t => {
  const f = await desktopFixture(t, 'read', { platform: 'win32' })
  const source = path.join(f.profile, 'DeepSeek Harness')
  const executable = path.join(source, 'DeepSeek Harness.exe')
  const archive = path.join(source, 'resources', 'app.asar')
  const cli = path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  fs.mkdirSync(path.dirname(archive), { recursive:true })
  fs.writeFileSync(executable, 'exe')
  fs.writeFileSync(archive, 'asar')
  const starts = []
  Object.assign(f.context, {
    harness: { executable, cli },
    spawnEmbedded: (name, _entry, env, launch) => {
      starts.push({ name, env, launch })
      return Object.assign(new EventEmitter(), { pid: 310, exit() {} })
    },
  })
  f.run('dshMaintenance.runtimeForStart = () => harness; getFreePort = async () => 18081')
  await f.restart()
  const { launch } = starts[0]
  assert.equal(path.basename(launch.executable), 'XW-DSH-Host.exe')
  assert.ok(launch.args.includes(path.join(path.dirname(launch.executable), path.relative(source, cli))))
  assert.match(launch.args[launch.args.indexOf('--profile') + 1], /^remote-console-[a-f0-9]{12}$/)
  assert.ok(launch.args.includes('--no-open'))
  fs.unlinkSync(archive)
  await f.restart()
  assert.equal(starts[1].launch.executable, undefined, 'a missing installation must not boot a stale or locked Harness')
  assert.equal(f.invoke('server-info').dsh.copyFailed, true)
})

test('Windows private and shared Codex both use the isolated desktop runtime but external servers stay external', async t => {
  const f = await desktopFixture(t, 'read', { platform: 'win32', loopback: true })
  f.codexBinary = path.join(f.profile, 'OpenAI', 'Codex', 'bin', 'build1', 'codex.exe')
  fs.mkdirSync(path.dirname(f.codexBinary), { recursive: true })
  fs.writeFileSync(f.codexBinary, 'v1')
  await f.restart()
  const staged = f.env().CODEX_APP_RUNTIME_CLI_PATH
  assert.ok(staged && staged !== f.codexBinary)
  assert.equal(fs.readFileSync(staged, 'utf8'), 'v1')
  let shared
  f.startCodex = ({ binary }) => {
    shared = binary
    return { running: true, endpoint: 'ws://127.0.0.1:18081', tokenFile: 'token', stop: noop }
  }
  await f.invoke('host-retry')
  assert.equal(shared, staged)
  assert.equal(f.env().DSH_HOST_CODEX_BINARY, undefined)
  await f.run('stopSharedCodex()')
  f.run("process.env.XW_CODE_CODEX_ENDPOINT = 'ws://127.0.0.1:18082'")
  await f.restart()
  assert.equal(f.env().DSH_HOST_CODEX_BINARY, undefined)
  assert.equal(f.env().XW_CODE_CODEX_ENDPOINT, 'ws://127.0.0.1:18082')
})

test('a failed Windows Codex snapshot does not re-open the original installation and can recover', async t => {
  const f = await desktopFixture(t, 'read', { platform: 'win32' })
  f.codexBinary = path.join(f.profile, 'OpenAI', 'Codex', 'bin', 'updating', 'codex.exe')
  await f.restart()
  assert.equal(f.env().DSH_HOST_CODEX, '0')
  assert.equal(f.invoke('server-info').codexCopyFailed, true)
  fs.mkdirSync(path.dirname(f.codexBinary), { recursive: true })
  fs.writeFileSync(f.codexBinary, 'v2')
  await f.restart()
  assert.notEqual(f.env().DSH_HOST_CODEX, '0')
  assert.equal(f.invoke('server-info').codexCopyFailed, false)
  assert.equal(fs.readFileSync(f.env().CODEX_APP_RUNTIME_CLI_PATH, 'utf8'), 'v2')
})
