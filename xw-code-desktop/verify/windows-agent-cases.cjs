const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createAgentRuntimes } = require('../src/windows-agent-runtime.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xw 更新-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const profile = path.join(root, 'user')
  const source = path.join(root, 'DeepSeek Harness')
  const executable = path.join(source, 'DeepSeek Harness.exe')
  const archive = path.join(source, 'resources', 'app.asar')
  const cli = path.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  const write = async (file, contents) => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, contents)
  }
  await write(executable, 'exe')
  await write(archive, 'first')
  await write(path.join(source, 'ffmpeg.dll'), 'dll')
  await write(path.join(source, 'locales', 'en-US.pak'), 'en')
  await write(path.join(source, 'Uninstall DeepSeek Harness.exe'), 'uninstaller')
  await write(path.join(archive + '.unpacked', 'native.node'), 'addon')
  await write(path.join(source, 'resources', 'runtime', 'bin', 'node.cmd'), 'node')
  const runtimes = createAgentRuntimes(profile, 'win32')
  return { root, profile, source, dsh: { executable, cli }, archive, write, runtimes }
}

test('Windows Harness runs outside the installation and refreshes only after replacement', async t => {
  const { profile, source, dsh, archive, runtimes } = await fixture(t)
  const copy = await runtimes.harness(dsh)
  const dir = path.dirname(copy.executable)
  assert.ok(dir.startsWith(profile + path.sep))
  assert.notEqual(path.basename(copy.executable), path.basename(dsh.executable))
  assert.equal(copy.cli, path.join(dir, path.relative(source, dsh.cli)))
  const snapshot = path.join(dir, 'resources', 'app.asar')
  for (const file of ['ffmpeg.dll', 'locales/en-US.pak', 'resources/runtime/bin/node.cmd', 'resources/app.asar.unpacked/native.node']) {
    assert.deepEqual(await fs.readFile(path.join(dir, file)), await fs.readFile(path.join(source, file)))
  }
  await assert.rejects(fs.access(path.join(dir, 'Uninstall DeepSeek Harness.exe')), { code: 'ENOENT' })
  assert.deepEqual(await runtimes.harness(dsh), copy)
  await fs.writeFile(path.join(archive + '.unpacked', 'native.node'), 'new addon')
  const nested = await runtimes.harness(dsh)
  assert.notEqual(nested.executable, copy.executable)
  assert.equal(await fs.readFile(path.join(path.dirname(nested.executable), 'resources/app.asar.unpacked/native.node'), 'utf8'), 'new addon')
  await fs.writeFile(archive, 'second version')
  const replacement = await runtimes.harness(dsh)
  assert.notEqual(replacement.executable, copy.executable)
  assert.equal(await fs.readFile(snapshot, 'utf8'), 'first')
  assert.equal(await fs.readFile(path.join(path.dirname(replacement.executable), 'resources/app.asar'), 'utf8'), 'second version')
  await fs.rename(source, source + '.old')
  await assert.rejects(runtimes.harness(dsh), { code: 'ENOENT' })
  await runtimes.close()
  await assert.rejects(fs.access(snapshot), { code: 'ENOENT' })
  await fs.access(source + '.old')
})

test('concurrent Windows runtime preparation shares one copy and removes it on close', async t => {
  const { dsh, profile, runtimes } = await fixture(t)
  const copies = await Promise.all(Array.from({ length: 8 }, () => runtimes.harness(dsh)))
  assert.equal(new Set(copies.map(copy => copy.executable)).size, 1)
  assert.equal((await fs.readdir(path.join(profile, 'agent-runtimes'))).length, 1)
  await runtimes.close()
  assert.deepEqual(await fs.readdir(path.join(profile, 'agent-runtimes')), [])
})

test('closing Windows runtimes drains pending discovery and refuses late copies', async t => {
  const { dsh, profile, runtimes } = await fixture(t)
  const pending = runtimes.harness(dsh)
  const rejected = assert.rejects(pending, /closed/)
  await runtimes.close()
  await rejected
  await assert.rejects(runtimes.harness(dsh), /closed/)
  const files = await fs.readdir(path.join(profile, 'agent-runtimes')).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  assert.deepEqual(files, [])
  await runtimes.close()
})

test('closing Windows runtimes waits for in-progress copying before removing the directory', async t => {
  const { dsh, profile, runtimes } = await fixture(t)
  const copyFile = fs.copyFile.bind(fs)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  t.mock.method(fs, 'copyFile', async (...args) => {
    started.resolve()
    await release.promise
    return copyFile(...args)
  })
  const pending = runtimes.harness(dsh)
  const rejected = assert.rejects(pending, /closed/)
  await started.promise
  let stopped = false
  const closing = runtimes.close().then(() => { stopped = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stopped, false)
  release.resolve()
  await Promise.all([closing, rejected])
  assert.deepEqual(await fs.readdir(path.join(profile, 'agent-runtimes')), [])
})

test('failed concurrent Windows copying cleans partial files and can retry', async t => {
  const { dsh, profile, runtimes } = await fixture(t)
  const copyFile = fs.copyFile.bind(fs)
  const firstCopy = Promise.withResolvers()
  const release = Promise.withResolvers()
  const copying = t.mock.method(fs, 'copyFile', async (...args) => {
    if (args[0] === dsh.executable) {
      firstCopy.resolve()
      await release.promise
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    }
    return copyFile(...args)
  })
  const first = runtimes.harness(dsh)
  const firstError = assert.rejects(first, { code: 'ENOSPC' })
  await firstCopy.promise
  const second = runtimes.harness(dsh)
  const secondError = assert.rejects(second, { code: 'ENOSPC' })
  release.resolve()
  await Promise.all([firstError, secondError])
  assert.deepEqual(await fs.readdir(path.join(profile, 'agent-runtimes')), [])
  copying.mock.restore()
  const copy = await runtimes.harness(dsh)
  assert.equal(await fs.readFile(copy.executable, 'utf8'), 'exe')
  await runtimes.close()
  assert.deepEqual(await fs.readdir(path.join(profile, 'agent-runtimes')), [])
})

test('Harness update isolation leaves a CLI and macOS unchanged and rejects linked payloads', async t => {
  const { root, profile, source, dsh, archive, runtimes } = await fixture(t)
  const cli = { executable: process.execPath, cli: path.join(root, 'bin.js') }
  assert.equal(await runtimes.harness(cli), cli)
  assert.equal(await createAgentRuntimes(profile, 'darwin').harness(dsh), dsh)
  await fs.symlink(source, path.join(archive + '.unpacked', 'redirect'), 'junction')
  await assert.rejects(runtimes.harness(dsh), /link/i)
  await fs.unlink(path.join(archive + '.unpacked', 'redirect'))
  const copy = await runtimes.harness(dsh)
  assert.notEqual(copy.executable, dsh.executable)
})

async function runImage(file, check) {
  const child = spawn(file, ['-e', 'process.send(process.execPath); process.on("disconnect",()=>process.exit(0))'],
    { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true })
  try {
    const [exe] = await once(child, 'message', { signal: AbortSignal.timeout(10000) })
    assert.equal(path.resolve(exe).toLowerCase(), path.resolve(file).toLowerCase())
    await check()
    assert.equal(child.exitCode, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill()
      await done
    }
  }
}

test('Windows updater can replace the original exe while the isolated Host runs', { skip: process.platform !== 'win32' }, async t => {
  const { dsh, archive, runtimes } = await fixture(t)
  await fs.copyFile(process.execPath, dsh.executable)
  // Positive control: the pre-fix launch keeps a real Windows executable mapped.
  await runImage(dsh.executable, () => assert.rejects(fs.truncate(dsh.executable, 0)))
  const copy = await runtimes.harness(dsh)
  await runImage(copy.executable, async () => {
    await fs.truncate(dsh.executable, 0)
    await fs.writeFile(archive, 'updated')
    assert.equal(await fs.readFile(path.join(path.dirname(copy.executable), 'resources/app.asar'), 'utf8'), 'first')
  })
})

test('Windows Codex copies only desktop CLI resources and respects independent installations', async t => {
  const { root, runtimes, write } = await fixture(t)
  for (const source of [
    path.join(root, 'WindowsApps', 'OpenAI.Codex_26.12.1.0_x64__2p2nqsd0c76g0', 'app', 'resources'),
    path.join(root, 'OpenAI', 'Codex', 'bin', 'build-id'),
  ]) {
    const binary = path.join(source, 'codex.exe')
    await write(binary, 'old')
    await write(path.join(source, 'codex-command-runner.exe'), 'runner')
    await write(path.join(source, 'codex-resources', 'voice', 'test.bin'), 'voice')
    await write(path.join(source, 'app.asar'), 'unrelated')
    const staged = await runtimes.codex(binary)
    assert.notEqual(staged, binary)
    assert.equal(path.basename(staged), 'codex.exe')
    assert.equal(await fs.readFile(path.join(path.dirname(staged), 'codex-command-runner.exe'), 'utf8'), 'runner')
    assert.equal(await fs.readFile(path.join(path.dirname(staged), 'codex-resources/voice/test.bin'), 'utf8'), 'voice')
    await assert.rejects(fs.access(path.join(path.dirname(staged), 'app.asar')), { code: 'ENOENT' })
    await fs.writeFile(binary, 'new build')
    assert.equal(await fs.readFile(staged, 'utf8'), 'old')
    assert.equal(await fs.readFile(await runtimes.codex(binary), 'utf8'), 'new build')
  }
  for (const other of ['codex', path.join(root, 'custom', 'codex.exe'), path.join(root, 'other.cmd')]) {
    assert.equal(await runtimes.codex(other), other)
  }
})

test('Windows Codex can replace its CLI while the isolated app server executable runs', { skip: process.platform !== 'win32' }, async t => {
  const { root, runtimes } = await fixture(t)
  const source = path.join(root, 'OpenAI', 'Codex', 'bin', 'current')
  const cli = path.join(source, 'codex.exe')
  await fs.mkdir(source, { recursive: true })
  await fs.copyFile(process.execPath, cli)
  await runImage(cli, () => assert.rejects(fs.truncate(cli, 0)))
  await runImage(await runtimes.codex(cli), async () => {
    await fs.truncate(cli, 0)
    await fs.writeFile(cli, 'replacement')
    assert.equal(await fs.readFile(cli, 'utf8'), 'replacement')
  })
})

test('Windows Electron runs the renamed Host with its own ASAR across installer replacement', { skip: process.platform !== 'win32' }, async t => {
  const { root, source, dsh, archive, runtimes, write } = await fixture(t)
  // Use the project's pinned Electron with a synthetic launcher. Never open
  // the user's app, profile or network. The child is a Node-only process.
  const electron = require('electron')
  const asar = require('@electron/asar')
  await fs.cp(path.dirname(electron), source, { recursive: true })
  await fs.copyFile(electron, dsh.executable)
  const payload = path.join(root, 'payload')
  await write(path.join(payload, path.relative(archive, dsh.cli)), `
    process.send({ image: process.execPath, marker: require('node:fs').readFileSync(__dirname + '/marker', 'utf8') })
    process.on('message', () => process.send(require('node:fs').readFileSync(__dirname + '/marker', 'utf8')))
  `)
  await write(path.join(payload, path.relative(archive, path.dirname(dsh.cli)), 'marker'), 'original')
  await asar.createPackage(payload, archive)
  const isolated = await runtimes.harness(dsh)
  const child = spawn(isolated.executable, ['--expose-internals', isolated.cli], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: root,
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  })
  const receive = () => once(child, 'message', { signal: AbortSignal.timeout(15000) }).then(([value]) => value)
  try {
    const ready = await receive()
    assert.equal(ready.image.toLowerCase(), isolated.executable.toLowerCase())
    assert.equal(ready.marker, 'original')
    await fs.rm(source, { recursive: true })
    await write(archive, 'replacement')
    const reply = receive()
    child.send('read again')
    assert.equal(await reply, 'original')
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill()
      await done
    }
  }
})
