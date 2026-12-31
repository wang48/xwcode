const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createServer } = require('node:net')
const { createRequire } = require('node:module')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { selectProfile } = require('../src/profile.cjs')
const { workspaceResume } = require('../src/workspace-resume.cjs')

const credentials = { account: 'fixture@example.invalid', password: 'fixture-only-pass', configured: true }
const network = { enabled: false, port: 18271, privateWorkspace: true }
const remote = 'https://remote.example.invalid'
const local = 'http://127.0.0.1:' + network.port
const noop = () => {}

function fixture(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-resume-'))
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }))
  const file = name => path.join(profile, name + '.json')
  const write = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value))
  const configure = () => { write('credentials', credentials); write('network', network) }
  return { profile, file, write, configure, read: name => JSON.parse(fs.readFileSync(file(name), 'utf8')) }
}

test('a reinstall retains the current profile even if its transient status file is gone', t => {
  const { profile } = fixture(t)
  const current = path.join(profile, 'XW Code')
  const legacy = path.join(profile, 'DeepSeek Remote')
  fs.mkdirSync(legacy)
  fs.mkdirSync(current)
  assert.equal(selectProfile(profile, 'XW Code'), legacy)
  fs.writeFileSync(path.join(current, 'resume.json'), '{"running":false}')
  assert.equal(selectProfile(profile, 'XW Code'), current)
})

test('legacy recovery requires confirmed local setup and keeps an explicit stop across lost preferences', t => {
  const f = fixture(t)
  const store = workspaceResume(f.profile, noop)
  assert.equal(store.load(credentials, false).running, false)
  f.configure()
  assert.equal(store.load({ ...credentials, configured: false }, false).running, false)
  assert.equal(store.load(credentials, true).running, false)
  f.write('resume', { destination: remote })
  assert.equal(store.load(credentials, false).running, false)
  f.write('resume', { destination: 'local', theme: 'dark' })
  assert.deepEqual(store.load(credentials, false), { running: true, destination: 'local', theme: 'dark', endpoints: [] })
  assert.equal(f.read('resume').running, true)
  f.write('resume', { running: false, destination: 'home' })
  assert.equal(store.load(credentials, false).running, false)
  fs.unlinkSync(f.file('resume'))
  assert.equal(store.load(credentials, false).running, false)
  assert.equal(f.read('resume').running, false)
  f.write('resume', { theme: 'light' })
  assert.equal(store.load(credentials, false).running, false)
  assert.equal(f.read('resume').theme, 'light')
})

test('a corrupt preference uses the last committed workspace without logging session data or enabling invalid listeners', t => {
  const f = fixture(t)
  const reports = []
  const store = workspaceResume(f.profile, message => reports.push(message))
  f.configure()
  fs.writeFileSync(f.file('resume'), 'broken record')
  assert.equal(store.load(credentials, false).running, false)
  const saved = { destination: remote, running: true, theme: 'light', autoDownload: true, endpoints: [remote] }
  store.save(saved)
  fs.writeFileSync(f.file('resume'), 'broken record')
  assert.deepEqual(store.load(credentials, false), saved)
  assert.deepEqual(f.read('resume'), saved)
  assert.ok(!reports.join('').includes('broken record'))
  assert.throws(() => store.serviceNetwork({ ...credentials, password: '' }), /登录信息/)
  for (const invalid of [null, { port: 8000 }, { ...network, port: 0 },
    { ...network, enabled: true, address: '0.0.0.0' }, { enabled: true, port: 8080 }]) {
    f.write('network', invalid)
    assert.throws(() => store.serviceNetwork(credentials), /地址/)
  }
})

// Run the real main-process startup and shutdown callbacks. Keep Electron,
// installers, child processes, credentials and networking inside the fixture.
function desktop(f, { platform = 'win32', paired, fail, pending, handshaking, loading, settingsFailure, realService } = {}) {
  const main = require.resolve('../main.js')
  const fromMain = createRequire(main)
  const events = []
  let ready, install, current
  const dialogs = []
  const app = Object.assign(new EventEmitter(), {
    commandLine: { hasSwitch: () => false, appendSwitch: noop }, isPackaged: true,
    setPath: noop, getPath: () => f.profile, setName: noop, setAppUserModelId: noop, getVersion: () => '1.0.1',
    requestSingleInstanceLock: () => true, whenReady: () => ({ then: start => { ready = start } }),
    exit: code => events.push('exit:' + code),
  })
  const permissions = {
    setPermissionCheckHandler(handler) { this.check = handler },
    setPermissionRequestHandler(handler) { this.request = handler },
  }
  const electron = { app, ipcMain: Object.assign(new EventEmitter(), { handle: noop }), nativeTheme: {},
    session: { defaultSession: permissions },
    Menu: { setApplicationMenu: noop }, dialog: { showErrorBox: (_title, detail) => dialogs.push(detail) } }
  const modules = {
    electron,
    './src/unread-badge.cjs': { attachUnreadBadge: noop },
    './src/desktop-logs.cjs': { createLog: () => ({ write: noop, end: noop }), diagnosticOutput: () => noop },
    './src/host-sharing.cjs': { sharingStore: () => ({ load() {
      if (paired === 'locked') throw new Error('fixture keychain unavailable')
      if (paired) return { enabled: paired === 'active' }
    } }) },
    './src/host-lifecycle.cjs': { createHostStarter: () => () => events.push('published-host') },
    './src/desktop-updater.cjs': { createDesktopUpdater: () => ({
      initialize: async () => events.push('verify-update'), snapshot: () => ({ phase: 'idle' }), stop: noop,
    }) },
    './src/update-schedule.cjs': { scheduleUpdateChecks: () => ({ stop: noop }) },
    './src/update-prompts.cjs': { createUpdatePrompts(options) { install = options.onInstalled; return { remind: async () => {} } } },
  }
  const contents = Object.assign(new EventEmitter(), { getURL: () => current, isDestroyed: () => false })
  const win = { isDestroyed: () => false, webContents: contents }
  const context = vm.createContext({
    __dirname: path.dirname(main), require: name => modules[name] ?? fromMain(name),
    process: { env: { DSH_DESKTOP_USER_DATA: f.profile }, platform, resourcesPath: f.profile,
      argv: ['--updated'], on: noop, versions: { node: 'test', electron: 'test' } },
    URL, AbortController, AbortSignal, setTimeout, clearTimeout, console,
  })
  const run = source => vm.runInContext(source, context)
  run(fs.readFileSync(main, 'utf8'))
  Object.assign(context, {
    createTray: noop, buildTrayMenu: noop, ensureSharedCodex: noop, killChild: noop,
    createWindow(url) {
      assert.equal(typeof permissions.check, 'function')
      assert.equal(typeof permissions.request, 'function')
      events.push(url)
      current = loading ? '' : url
      return win
    },
    loadWorkspacePage(url) { events.push(url); current = url },
    openServerManager(section) {
      events.push('settings:' + section)
      if (settingsFailure) throw new Error('fixture settings view failed')
    },
    ...(!realService && { async startServices(signal, settings) {
      events.push('service:' + settings.port)
      if (fail) throw new Error('fixture port occupied')
      run("writeStatus({ phase: 'ready', url: '" + local + "' })")
      return { startupSignal: signal, hostReady: handshaking ?? Promise.resolve() }
    } }),
  })
  if (pending) {
    fs.mkdirSync(path.join(f.profile, 'desktop-updates'), { recursive: true })
    f.write('desktop-updates/pending', {})
  }
  return { run, app, ready, events, install, dialogs, contents, home: run('homeUrl'), current: () => current,
    finish(url = run('homeUrl')) { current = url; contents.emit('did-finish-load') } }
}

test('Windows and macOS draw recovery first, restore a local workspace and keep it through update shutdown', async t => {
  for (const platform of ['win32', 'darwin']) {
    const f = fixture(t)
    f.configure()
    const d = desktop(f, { platform, pending: true })
    d.app.emit('second-instance')
    d.app.emit('activate')
    assert.deepEqual(d.events, [])
    await d.ready()
    assert.deepEqual(d.events, [d.home, 'verify-update', 'service:' + network.port, local])
    await d.install()
    assert.equal(d.events.at(-1), 'exit:0')
    assert.deepEqual(f.read('resume'), { destination: 'local', running: true, endpoints: [] })
    assert.deepEqual(f.read('network'), network)
    assert.deepEqual(f.read('credentials'), credentials)
    fs.unlinkSync(f.file('resume'))
    const after = desktop(f, { platform })
    await after.ready()
    assert.equal(after.current(), local)
    await after.run('toggleServer(false)')
    await after.run('shutdownAndExit()')
    assert.equal(f.read('resume').running, false)
    const stopped = desktop(f, { platform })
    await stopped.ready()
    assert.deepEqual(stopped.events, [stopped.home, 'verify-update'])
  }
})

test('paired, paused and locked sharing never infer local service startup, and remote-only opens directly', async t => {
  for (const paired of ['active', 'paused', 'locked', undefined]) {
    const f = fixture(t)
    f.configure()
    if (!paired) f.write('resume', { running: false, destination: remote })
    const d = desktop(f, { paired })
    await d.ready()
    assert.deepEqual(d.events, paired === 'active' ? [d.home, 'published-host']
      : [paired ? d.home : remote + '/__dsh_console__/index.html'])
  }
})

test('a LAN listener requires an explicit start in the primary or backup preferences', async t => {
  for (const record of [undefined, 'legacy', 'resume', 'resume.backup']) {
    const f = fixture(t)
    f.configure()
    f.write('network', { enabled: true, address: '0.0.0.0', port: network.port })
    if (record === 'legacy') f.write('resume', { destination: 'local' })
    else if (record) f.write(record, { destination: 'local', running: true })
    const d = desktop(f)
    await d.ready()
    const allowed = record === 'resume' || record === 'resume.backup'
    assert.deepEqual(d.events, allowed ? [d.home, 'service:' + network.port, local] : [d.home])
    assert.equal(d.run('resumeState.running'), allowed)
  }
})

test('a failed stop write leaves the local workspace and retries the opt-out at quit or update', async t => {
  for (const destination of ['local', remote]) {
    const f = fixture(t)
    f.configure()
    f.write('resume', { destination, running: true })
    const d = desktop(f)
    await d.ready()
    const blocker = f.file('resume') + '.tmp'
    fs.mkdirSync(blocker)
    await assert.rejects(d.run('toggleServer(false)'), /本机服务已停止.*退出.*重试/)
    const expected = destination === 'local' ? 'home' : remote
    assert.equal(d.current(), destination === 'local' ? d.home : remote + '/__dsh_console__/index.html')
    assert.equal(d.run('state.phase'), 'stopped')
    assert.equal(d.run('resumeState.running'), false)
    assert.equal(d.run('resumeState.destination'), expected)
    assert.equal(f.read('resume').running, true)
    fs.rmdirSync(blocker)
    if (destination === 'local') await d.run('shutdownAndExit()')
    else await d.install()
    for (const name of ['resume', 'resume.backup']) {
      assert.equal(f.read(name).running, false)
      assert.equal(f.read(name).destination, expected)
    }
    const reopened = desktop(f)
    await reopened.ready()
    assert.ok(!reopened.events.some(event => event.startsWith('service:')))
  }
})

test('a failed stop backup is repaired by the next preference save without reviving the service', async t => {
  const f = fixture(t)
  f.configure()
  const d = desktop(f)
  await d.ready()
  const blocker = f.file('resume.backup') + '.tmp'
  fs.mkdirSync(blocker)
  await assert.rejects(d.run('toggleServer(false)'), /本机服务已停止/)
  assert.equal(d.current(), d.home)
  assert.equal(f.read('resume').running, false)
  assert.equal(f.read('resume.backup').running, true)
  fs.rmdirSync(blocker)
  d.run("saveResume({ theme: 'dark' })")
  assert.equal(f.read('resume.backup').running, false)
  assert.equal(f.read('resume.backup').theme, 'dark')
  assert.equal(f.read('resume.backup').destination, 'home')
})

test('a remote workspace and its independent local service both survive an update, even with a separate Host binding', async t => {
  const f = fixture(t)
  f.configure()
  const lan = { enabled: true, address: '0.0.0.0', port: 19999 }
  f.write('network', lan)
  f.write('resume', { running: true, destination: remote })
  const d = desktop(f, { paired: 'active' })
  await d.ready()
  assert.deepEqual(d.events, [remote + '/__dsh_console__/index.html', 'published-host', 'service:19999'])
  await d.install()
  assert.equal(f.read('resume').destination, remote)
  assert.equal(f.read('resume').running, true)
  assert.deepEqual(f.read('network'), lan)
})

test('restoring a direct workspace never requires a working LAN listener or resumes a paused pairing', async t => {
  for (const running of [true, false]) {
    const f = fixture(t)
    f.configure()
    f.write('resume', { running, destination: 'direct' })
    const d = desktop(f, { paired: 'paused', fail: running })
    await d.ready()
    assert.equal(d.current(), d.home + '?local')
    assert.equal(d.events.includes('published-host'), false)
    assert.equal(d.events.filter(event => event.startsWith('service:')).length, running ? 1 : 0)
    assert.equal(f.read('resume').destination, 'direct')
  }
})

test('invalid local settings do not start a listener, block independent pairing or overwrite the original file', async t => {
  const f = fixture(t)
  f.configure()
  fs.writeFileSync(f.file('network'), '{')
  f.write('resume', { running: true, destination: remote })
  const d = desktop(f, { paired: 'active' })
  await d.ready()
  assert.deepEqual(d.events, [remote + '/__dsh_console__/index.html', 'published-host'])
  assert.equal(d.run('state.phase'), 'error')
  assert.equal(d.run('readNetworkConfig().enabled'), false)
  assert.equal(fs.readFileSync(f.file('network'), 'utf8'), '{')
})

test('service startup errors keep the original destination and intent for an ordinary restart', async t => {
  for (const destination of ['local', remote]) {
    const f = fixture(t)
    f.configure()
    f.write('resume', { running: true, destination })
    const d = desktop(f, { fail: true })
    await d.ready()
    assert.equal(d.run('workspaceRestored'), true)
    assert.equal(d.events.includes('settings:network'), false)
    if (destination === remote) assert.equal(d.current(), remote + '/__dsh_console__/index.html')
    await d.run('shutdownAndExit()')
    assert.equal(f.read('resume').running, true)
    assert.equal(f.read('resume').destination, destination)
  }
})

test('an explicit stop cancels startup without waiting for the Host or persisting a stale start', { timeout: 3000 }, async t => {
  const f = fixture(t)
  f.configure()
  const d = desktop(f, { handshaking: new Promise(noop) })
  const boot = d.ready()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(d.run('workspaceRestored'), false)
  await d.run('toggleServer(false)')
  await boot
  assert.equal(d.run('workspaceRestored'), true)
  assert.equal(f.read('resume').running, false)
  assert.equal(d.current(), d.home)
})

test('a fast restore failure keeps the home page and its port error available', async t => {
  const f = fixture(t)
  f.configure()
  const d = desktop(f, { fail: true, loading: true })
  await d.ready()
  assert.equal(d.run('workspaceRestored'), true)
  assert.match(d.run('restorationError'), /port occupied/)
  assert.equal(d.events.includes('settings:network'), false)
  d.finish()
  assert.equal(d.events.includes('settings:network'), false)
  assert.equal(d.current(), d.home)
  assert.equal(d.contents.listenerCount('did-finish-load'), 0)
  assert.deepEqual(d.dialogs, [])
  assert.equal(d.events.some(event => event.startsWith('exit:')), false)
})

test('restore recovery never replaces a newer destination or reopens settings after an explicit stop', async t => {
  for (const destination of [remote, 'destroyed', 'stopped']) {
    const f = fixture(t)
    f.configure()
    const d = desktop(f, { fail: true, loading: true })
    await d.ready()
    if (destination === 'stopped') {
      await d.run('toggleServer(false)')
      d.finish()
      assert.equal(d.run('restorationError'), '')
    } else if (destination === 'destroyed') d.contents.emit('destroyed')
    else d.finish(destination)
    assert.equal(d.events.includes('settings:network'), false)
    assert.equal(d.contents.listenerCount('did-finish-load'), 0)
    assert.equal(d.contents.listenerCount('destroyed'), 0)
    assert.deepEqual(d.dialogs, [])
  }
})

test('an occupied port and a broken recovery view leave repeated launches usable and preserve configuration', async t => {
  const blocker = createServer()
  await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise(resolve => blocker.close(resolve)))
  const port = blocker.address().port
  const f = fixture(t)
  f.configure()
  f.write('network', { ...network, port })
  f.write('resume', { running: true, destination: 'local' })
  for (let attempt = 0; attempt < 2; attempt++) {
    const d = desktop(f, { realService: true, settingsFailure: true })
    await d.ready()
    assert.deepEqual(d.dialogs, [])
    assert.equal(d.events.some(event => event.startsWith('exit:')), false)
    assert.equal(d.run('workspaceRestored'), true)
    assert.equal(d.current(), d.home)
    assert.equal(d.events.includes('settings:network'), false)
    assert.equal(d.run('state.phase'), 'error')
    assert.match(d.run('restorationError'), new RegExp('端口 ' + port + ' 已被占用'))
    assert.equal(d.run('serverProc'), null)
    assert.equal(d.run('webProc'), null)
    assert.deepEqual(f.read('network'), { ...network, port })
    assert.deepEqual(f.read('credentials'), credentials)
    if (attempt === 1) {
      await d.run('toggleServer(false)')
      assert.equal(d.run('restorationError'), '')
    }
    await d.run('shutdownAndExit()')
    assert.equal(f.read('resume').running, attempt === 0)
  }
  const stopped = desktop(f, { realService: true })
  await stopped.ready()
  assert.equal(stopped.run('state.phase'), 'stopped')
  assert.deepEqual(stopped.dialogs, [])
})
