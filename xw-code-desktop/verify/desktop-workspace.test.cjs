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
    URL, win, manager, origin, local, AbortController, AbortSignal, setTimeout, clearTimeout, console,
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
  f.invoke = (name, ...args) => handlers.get('desktop:' + name)({ sender: manager, senderFrame: manager.mainFrame }, ...args)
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
