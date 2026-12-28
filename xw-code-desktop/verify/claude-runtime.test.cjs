const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { tmpdir } = require('node:os')
const { createClaudeDesktopRuntime, resolveClaudeExecutable, resolveNodeExecutable } = require('../src/claude-runtime.cjs')

function fixture(t) {
  const root = path.resolve('test-home')
  const files = new Set()
  t.mock.method(fs, 'existsSync', file => files.has(file))
  t.mock.method(fs, 'statSync', file => {
    if (!files.has(file)) throw new Error('ENOENT')
    return { isFile: () => true }
  })
  function install(...parts) {
    const file = path.join(root, ...parts)
    files.add(file)
    return file
  }
  return { root, install }
}

test('Claude and Node prefer existing overrides and ignore missing ones', t => {
  const { root, install } = fixture(t)
  const cli = install('bin', 'claude')
  const node = install('bin', 'node')
  const env = {
    PATH: path.join(root, 'bin'),
    CLAUDE_CODE_EXECUTABLE: install('Custom CLI', 'claude'),
    DSH_HOST_CLAUDE_NODE: install('Custom Node', 'node'),
  }
  const options = { env, home: root, platform: 'darwin' }
  assert.equal(resolveClaudeExecutable(options), env.CLAUDE_CODE_EXECUTABLE)
  assert.equal(resolveNodeExecutable(options), env.DSH_HOST_CLAUDE_NODE)
  env.CLAUDE_CODE_EXECUTABLE = env.DSH_HOST_CLAUDE_NODE = path.join(root, 'missing')
  assert.equal(resolveClaudeExecutable(options), cli)
  assert.equal(resolveNodeExecutable(options), node)
})

test('Windows searches each PATH entry and its npm package before global npm', t => {
  const { root, install } = fixture(t)
  const npmBinary = path.join('node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
  const env = { APPDATA: root, PATH: [path.join(root, 'first'), path.join(root, 'next')].join(path.delimiter) }
  const options = { env, home: root, platform: 'win32' }
  install('.local', 'bin', 'claude.exe')
  const globalCli = install('npm', npmBinary)
  assert.equal(resolveClaudeExecutable(options), globalCli)
  const second = install('next', 'claude.exe')
  assert.equal(resolveClaudeExecutable(options), second)
  const packaged = install('first', npmBinary)
  assert.equal(resolveClaudeExecutable(options), packaged)
  const native = install('first', 'claude.exe')
  assert.equal(resolveClaudeExecutable(options), native)
})

test('Claude checks both home locations and reports a missing CLI', t => {
  const { root, install } = fixture(t)
  const options = { env: {}, home: root, platform: 'darwin' }
  assert.equal(resolveClaudeExecutable(options), '')
  const legacy = install('.claude', 'local', 'claude')
  assert.equal(resolveClaudeExecutable(options), legacy)
  const local = install('.local', 'bin', 'claude')
  assert.equal(resolveClaudeExecutable(options), local)
})

test('Node skips the current executable and falls back to it only after searching PATH', t => {
  const { root, install } = fixture(t)
  const execPath = install('self', 'node.exe')
  const env = { PATH: [path.dirname(execPath), path.join(root, 'system')].join(path.delimiter) }
  const options = { env, execPath, platform: 'win32' }
  assert.equal(resolveNodeExecutable(options), execPath)
  const system = install('system', 'node.exe')
  assert.equal(resolveNodeExecutable(options), system)
})

const nativeId = '457ad48d-622c-4726-bbaa-ab88e711b876'
const otherId = '12345678-4321-4000-8000-111111111111'

function desktopFixture(t, platform = 'darwin') {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'xw-claude-test-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const env = { CLAUDE_CONFIG_DIR: path.join(home, 'config'), LOCALAPPDATA: path.join(home, 'Local') }
  const cwd = path.join(home, 'work tree & code')
  fs.mkdirSync(cwd)
  const transcript = path.join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-z0-9]/gi, '-'), nativeId + '.jsonl')
  const applications = path.join(home, 'Applications')
  const binary = path.join(home, '.local', 'bin', platform === 'win32' ? 'claude.exe' : 'claude')
  const app = platform === 'win32' ? path.join(env.LOCALAPPDATA, 'AnthropicClaude', 'app-1.2.3', 'claude.exe')
    : path.join(applications, 'Claude.app', 'Contents', 'MacOS', 'Claude')
  const write = (file, text = '') => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  const run = t.mock.fn(async () => ({ stdout: '  --desktop  Open\n  -r, --resume [value]  Resume' }))
  const launch = t.mock.fn(() => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('exit', 0))
    return child
  })
  // A system-wide Homebrew install must not turn a missing fixture CLI into a live one.
  if (platform === 'darwin') {
    const stat = fs.statSync
    t.mock.method(fs, 'statSync', (name, ...args) => {
      if (name === '/opt/homebrew/bin/claude' || name === '/usr/local/bin/claude') throw new Error('ENOENT')
      return stat(name, ...args)
    })
  }
  const runtime = createClaudeDesktopRuntime({ home, env, platform, applicationDirs: [applications], run, launch })
  const message = { type: 'user', cwd, sessionId: nativeId, isSidechain: false, message: { role: 'user', content: 'fixture' } }
  return { ...runtime, home, env, app, cwd, binary, write, transcript, message, run, launch }
}

for (const platform of ['darwin', 'win32']) {
  test(`Claude Desktop detects ${platform} app, CLI and help flags separately`, async t => {
    const f = desktopFixture(t, platform)
    const unavailable = async reason => {
      const status = await f.claudeDesktopStatus()
      assert.equal(status.available, false)
      assert.match(status.reason, reason)
    }
    await unavailable(/桌面端/)
    f.write(f.app)
    await unavailable(/CLI/)
    assert.equal(f.run.mock.callCount(), 0)
    f.write(f.binary)
    for (const stdout of ['--desktop-preview\n--resume', '--desktop', 'Usage: claude --desktop --resume']) {
      f.run.mock.mockImplementationOnce(async () => ({ stdout }))
      await unavailable(/不支持/)
    }
    f.run.mock.mockImplementationOnce(async () => { throw new Error('private diagnostic') })
    await unavailable(/^无法检查[^a-z]*Claude Code CLI 的桌面恢复能力。$/)
    assert.deepEqual(await f.claudeDesktopStatus(), { available: true })
    const [file, args, options] = f.run.mock.calls[0].arguments
    assert.equal(file, f.binary)
    assert.deepEqual(args, ['--help'])
    assert.equal(options.shell, false)
    assert.equal(f.launch.mock.callCount(), 0)
  })
}

for (const platform of ['darwin', 'win32']) {
  test(`Claude Desktop ${platform} index, CLI text support and adapter are independent`, async t => {
    const { probeDesktop } = require('../src/claude-desktop-consent.cjs')
    const f = desktopFixture(t, platform)
    const probe = adapter => probeDesktop(f.claudeDesktopIntegration, adapter)
    const flags = ['-r, --resume [value]', '-p, --print', '--output-format <value>', '--safe-mode', '--tools <list>',
      '--strict-mcp-config', '--disable-slash-commands', '--permission-prompts <mode>']
    assert.equal(f.claudeDesktopInstalled(), false)
    assert.equal(await probe(), undefined)
    const base = platform === 'darwin' ? path.join(f.home, 'Library', 'Application Support')
      : path.join(f.env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming')
    fs.mkdirSync(path.join(base, 'Claude-3p', 'claude-code-sessions'), { recursive: true })
    for (const adapter of ['', 'adapter']) assert.deepEqual(await probe(adapter), { mode: 'read', binary: '' })
    assert.equal(f.run.mock.callCount(), 0)
    f.write(f.binary)
    assert.equal(f.claudeDesktopInstalled(), true)
    assert.equal(f.run.mock.callCount(), 0, 'showing a sidebar hint does not invoke the CLI')
    for (const missing of flags) {
      f.run.mock.mockImplementationOnce(async () => ({ stdout: flags.filter(flag => flag !== missing).join('\n') }))
      assert.equal((await probe()).mode, 'read', missing)
    }
    f.run.mock.mockImplementationOnce(async () => ({ stdout: flags.join('\n') }))
    assert.deepEqual(await probe(), { mode: 'text', binary: f.binary })
    assert.deepEqual(await probe('adapter'), { mode: 'acp', binary: f.binary })
    assert.equal((await f.claudeDesktopStatus()).available, false)
    assert.equal(f.launch.mock.callCount(), 0)
  })
}

test('Windows text mode can fall back to a verified Desktop CLI without changing ACP or explicit CLI choices', async t => {
  const f = desktopFixture(t, 'win32')
  f.env.SystemRoot = path.join(f.home, 'Windows')
  f.env.APPDATA = path.join(f.home, 'Roaming')
  f.write(f.app)
  f.write(f.binary)
  const local = path.join(f.env.LOCALAPPDATA, 'Claude-3p', 'claude-code')
  const newest = path.join(local, '2.1.358', '30b9c0b19dc4', 'claude.exe')
  const older = path.join(f.env.APPDATA, 'Claude', 'claude-code', '2.1.99', 'aaaaaaaaaaaa', 'claude.exe')
  for (const file of [newest, older, path.join(local, '3.0.0', 'not-a-build', 'claude.exe')]) f.write(file)
  const required = '--resume\n--print\n--output-format json\n--safe-mode\n--tools\n--strict-mcp-config\n--disable-slash-commands'
  const supported = required + '\n--permission-prompts <target>'
  const verified = new Set([newest])
  const launched = []
  const checked = []
  const help = new Map([[newest, supported], [older, supported]])
  f.run.mock.mockImplementation(async (exe, args, opts) => {
    if (exe.endsWith('powershell.exe')) {
      const candidate = opts.env.XW_CLAUDE_CANDIDATE
      checked.push(candidate)
      assert.equal(args.join(' ').includes(candidate), false)
      assert.equal(opts.shell, false)
      return { stdout: verified.has(candidate) ? 'verified\r\n' : '' }
    }
    launched.push(exe)
    assert.deepEqual(args, ['--help'])
    return { stdout: help.get(exe) ?? required }
  })
  const probe = f.claudeDesktopIntegration
  assert.deepEqual(await probe(), { installed: true, mode: 'text', binary: newest })
  assert.deepEqual(launched, [f.binary, newest])
  assert.deepEqual(checked, [newest])
  assert.equal((await probe({ adapter: true })).binary, f.binary)
  f.env.CLAUDE_CODE_EXECUTABLE = f.binary
  assert.equal((await probe()).mode, 'read')
  delete f.env.CLAUDE_CODE_EXECUTABLE
  help.set(f.binary, supported)
  assert.equal((await probe()).binary, f.binary)
  assert.deepEqual(checked, [newest])

  fs.unlinkSync(f.binary)
  launched.length = 0
  verified.clear()
  assert.equal((await probe()).mode, 'read')
  assert.deepEqual(checked.slice(1), [newest, older])
  assert.deepEqual(launched, [], 'unverified files must never be executed')
  verified.add(newest)
  help.set(newest, required)
  assert.equal((await probe()).mode, 'read', 'signature alone is insufficient')
  verified.add(older)
  assert.deepEqual(await probe(), { installed: true, mode: 'text', binary: older })
})

test('Windows detects the LocalAppData Claude-3p index and prevents a duplicate import', async t => {
  const f = desktopFixture(t, 'win32')
  const sessionId = `local_${otherId}`
  const file = path.join(f.env.LOCALAPPDATA, 'Claude-3p', 'claude-code-sessions', nativeId, otherId, `${sessionId}.json`)
  f.write(file, JSON.stringify({ recordKind: 'ccd', sessionId, cliSessionId: nativeId, cwd: f.cwd }))
  assert.equal(f.claudeDesktopInstalled(), true)
  f.write(f.app)
  f.write(f.binary)
  f.write(f.transcript, JSON.stringify(f.message))
  await assert.rejects(f.resumeClaudeDesktop(nativeId, f.cwd, () => true, { checkDesktopIndex: true }), /原来的 Code 标签页/)
  assert.equal(f.launch.mock.callCount(), 0)
})

test('Claude Desktop rejects unsupported systems, relative PATH overrides and Windows shell shims', async t => {
  const f = desktopFixture(t, 'linux')
  assert.equal((await f.claudeDesktopStatus()).available, false)
  assert.equal(f.run.mock.callCount(), 0)
  const { root, install } = fixture(t)
  const env = { PATH: '.', CLAUDE_CODE_EXECUTABLE: install('claude.cmd') }
  assert.equal(resolveClaudeExecutable({ platform: 'win32', env, home: root }), '')
})

test('native resume uses only the matched UUID, exact workspace and the CLI that advertised both options', async t => {
  const f = desktopFixture(t)
  f.write(f.app)
  f.write(f.binary)
  f.write(f.transcript, [{ type: 'file-history-snapshot' }, f.message].map(row => JSON.stringify(row)).join('\n'))
  await f.resumeClaudeDesktop(nativeId, f.cwd)
  assert.equal(f.launch.mock.callCount(), 1)
  const [binary, args, options] = f.launch.mock.calls[0].arguments
  assert.equal(binary, f.binary)
  assert.deepEqual(args, ['--desktop', '--resume', nativeId])
  assert.equal(options.cwd, f.cwd)
  assert.equal(options.shell, false)
  assert.equal(options.stdio, 'ignore')
  f.launch.mock.mockImplementationOnce(() => { throw new Error('private error') })
  await assert.rejects(f.resumeClaudeDesktop(nativeId, f.cwd), /未能打开桌面端/)
  f.launch.mock.mockImplementationOnce(() => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('exit', 1))
    return child
  })
  await assert.rejects(f.resumeClaudeDesktop(nativeId, f.cwd), /未能打开桌面端/)
})

for (const platform of ['darwin', 'win32']) {
  test(`native resume on ${platform} checks for a new Code tab after the CLI probe only with Desktop consent`, async t => {
    const f = desktopFixture(t, platform)
    f.write(f.app)
    f.write(f.binary)
    f.write(f.transcript, JSON.stringify(f.message))
    const base = platform === 'darwin' ? path.join(f.home, 'Library', 'Application Support')
      : path.join(f.env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming')
    const sessionId = `local_${otherId}`
    const file = path.join(base, 'Claude-3p', 'claude-code-sessions', nativeId, otherId, `${sessionId}.json`)
    const writeIndex = cliSessionId => f.write(file, JSON.stringify({ sessionId, cliSessionId, cwd: f.cwd }))
    const resume = () => f.resumeClaudeDesktop(nativeId, f.cwd, () => true, { checkDesktopIndex: true })
    writeIndex(otherId)
    await resume()
    f.run.mock.mockImplementationOnce(async () => {
      // The idle GUI can acquire this session without a writer or transcript change.
      writeIndex(nativeId)
      return { stdout: '--desktop\n--resume' }
    })
    await assert.rejects(resume(), /原来的 Code 标签页/)
    assert.equal(f.launch.mock.callCount(), 1)
    // Existing CLI-only handoff does not have permission to inspect the desktop catalog.
    await f.resumeClaudeDesktop(nativeId, f.cwd)
    assert.equal(f.launch.mock.callCount(), 2)
  })
}

test('native resume rejects guessed IDs, ambiguous worktrees, sidechains and untrusted transcript paths', async t => {
  const f = desktopFixture(t)
  f.write(f.app)
  f.write(f.binary)
  const reject = (id, cwd) => assert.rejects(f.resumeClaudeDesktop(id, cwd), /无法核对/)
  await reject(nativeId, f.cwd)
  f.write(f.transcript, JSON.stringify(f.message))
  for (const id of [otherId, '--continue', nativeId + '\n', '../' + nativeId, 'claude:' + nativeId, null]) await reject(id, f.cwd)
  const collision = path.join(f.home, 'work-tree-&-code')
  fs.mkdirSync(collision)
  for (const cwd of ['.', f.cwd + path.sep + '.', collision, f.home, null]) await reject(nativeId, cwd)
  for (const invalid of [{ sessionId: otherId }, { cwd: collision }, { type: 'summary' }, { isSidechain: true },
    { isRemote: true }, { entrypoint: 'ssh' }, { agentId: 'worker' }, { message: undefined }]) {
    f.write(f.transcript, JSON.stringify({ ...f.message, ...invalid }))
    await reject(nativeId, f.cwd)
  }
  if (process.platform !== 'win32') {
    const untrusted = path.join(f.cwd, 'fake.jsonl')
    f.write(untrusted, JSON.stringify(f.message))
    fs.unlinkSync(f.transcript)
    fs.symlinkSync(untrusted, f.transcript)
    await reject(nativeId, f.cwd)
  }
  assert.equal(f.run.mock.callCount(), 0)
  assert.equal(f.launch.mock.callCount(), 0)
})

test('only a live process registered for the same native session blocks handoff', async t => {
  const f = desktopFixture(t)
  f.write(f.app)
  f.write(f.binary)
  f.write(f.transcript, JSON.stringify(f.message))
  const marker = (pid, sessionId) => f.write(path.join(f.env.CLAUDE_CONFIG_DIR, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId }))
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(signal, 0)
    if (pid === 10) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    assert.equal(pid, 11)
    return true
  })
  marker(10, nativeId)
  marker(11, otherId)
  await f.resumeClaudeDesktop(nativeId, f.cwd)
  marker(11, nativeId)
  await assert.rejects(f.resumeClaudeDesktop(nativeId, f.cwd), /释放会话/)
  if (process.platform !== 'win32') {
    const directory = path.join(f.env.CLAUDE_CONFIG_DIR, 'sessions')
    fs.renameSync(directory, directory + '-original')
    fs.symlinkSync(f.cwd, directory)
    await assert.rejects(f.resumeClaudeDesktop(nativeId, f.cwd), /释放会话/)
  }
  assert.equal(f.launch.mock.callCount(), 1)
})
