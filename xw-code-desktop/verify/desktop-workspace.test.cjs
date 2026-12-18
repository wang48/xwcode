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
function fixture(t, origin = remote) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-workspace-'))
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }))
  const old = { account: 'test@example.invalid', password: 'original-password' }
  serviceConfig(profile).save({ enabled: false, port: 8080 }, old)
  const handlers = new Map()
  const ipcMain = Object.assign(new EventEmitter(), { handle: (name, handler) => handlers.set(name, handler) })
  const app = Object.assign(new EventEmitter(), {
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
    __dirname: path.dirname(entry), process: { env: { DSH_DESKTOP_USER_DATA: profile }, platform: 'linux', argv: [], on: noop },
    require: name => {
      if (name === 'electron') return electron
      if (name === './src/unread-badge.cjs') return { attachUnreadBadge: noop }
      return fromMain(name)
    },
    URL, win, manager, origin, local, AbortController, setTimeout, clearTimeout, console,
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
  f.context.startServices = async (_signal, network) => {
    waiting.resolve(network)
    return { url: local, hostReady: ready.promise }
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
  f.context.startServices = async () => {
    attempts.push([f.run('readNetworkConfig().port'), f.run('credentials.password')])
    if (attempts.length === 1) throw Error('port occupied')
    return { url: local, hostReady: Promise.resolve() }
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
