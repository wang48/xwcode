const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { resolveWindowsDshRuntime, resolveMacDshRuntime, probeDshRuntime } = require('../src/dsh-runtime.cjs')

test('detects a relocated Harness installation through its shortcut or PATH after an update', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-dsh-discovery-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file, content = '') => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  const install = path.join(root, 'Custom Install')
  const target = path.join(install, 'DeepSeek Harness.exe')
  const pkg = path.join(install, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  const cli = path.join(pkg, 'lib', 'cli.js')
  const bin = path.join(install, 'resources', 'runtime', 'cli', 'bin')
  write(target)
  write(cli)
  write(path.join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version: '0.2.2-rc.5' }))
  write(path.join(bin, 'dsh.cmd'))
  const desktop = path.join(root, 'Desktop')
  write(path.join(desktop, 'DeepSeek Harness.lnk'))
  const expected = { executable: target, cli }
  assert.deepEqual(resolveWindowsDshRuntime({ desktop, env: {}, readShortcutLink: () => ({ target }) }), expected)
  assert.deepEqual(resolveWindowsDshRuntime({ env: { PATH: bin } }), expected)
  fs.unlinkSync(cli)
  assert.equal(resolveWindowsDshRuntime({ desktop, env: { PATH: bin }, readShortcutLink: () => ({ target }) }), undefined)
})

test('finds a macOS Harness bundle and falls back to a compatible global npm CLI', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xw-code-mac-dsh-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const options = { applicationDirs: [root], env: { PATH: path.join(root, 'prefix', 'bin') } }
  const contents = path.join(root, 'DeepSeek Harness.app', 'Contents')
  const executable = path.join(contents, 'MacOS', 'DeepSeek Harness')
  fs.mkdirSync(path.dirname(executable), { recursive: true })
  fs.writeFileSync(executable, '')
  function addCli(modules, name, entry, version) {
    const pkg = path.join(modules, '@deepseek-ai', name)
    fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true })
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/' + name, version }))
    const cli = path.join(pkg, 'lib', entry)
    fs.writeFileSync(cli, '')
    return cli
  }
  const modules = path.join(root, 'prefix', 'lib', 'node_modules')
  addCli(modules, 'dsh', 'bin.js', '0.1.9')
  assert.equal(resolveMacDshRuntime(options), undefined)
  const npmCli = addCli(modules, 'dsh', 'bin.js', '0.2.2')
  assert.deepEqual(resolveMacDshRuntime(options), { executable: process.execPath, cli: npmCli })
  const bundleCli = addCli(path.join(contents, 'Resources', 'app.asar', 'dsh', 'node_modules'),
    'dsh-desktop-host', 'cli.js', '0.2.2-rc.5')
  assert.deepEqual(resolveMacDshRuntime(options), { executable, cli: bundleCli })
})

test('the Windows probe releases the application archive and reads the replacement', { skip: process.platform !== 'win32' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xw dsh 更新-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const app = path.join(root, 'Harness', 'DeepSeek Harness.exe')
  const archive = path.join(path.dirname(app), 'resources', 'app.asar')
  const modules = path.join('dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host')
  fs.mkdirSync(path.dirname(archive), { recursive: true })
  fs.writeFileSync(app, '')
  fs.writeFileSync(path.join(root, 'DeepSeek Harness.lnk'), '')
  // CI installs dependencies with --ignore-scripts. Also exercise a real
  // ASAR with Electron when its runtime is available in the checkout.
  const electron = path.join(__dirname, '../node_modules/electron/dist/electron.exe')
  const packaged = fs.existsSync(electron)
  const options = {
    desktop: root, readShortcutLink: () => ({ target: app }),
    env: { SystemRoot: process.env.SystemRoot, PATH: '', TEMP: root, TMP: root },
    executable: packaged ? electron : process.execPath,
  }
  async function install(version) {
    const source = packaged ? path.join(root, version) : archive
    const dir = path.join(source, modules)
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-desktop-host', version }))
    fs.writeFileSync(path.join(dir, 'lib', 'cli.js'), '')
    if (packaged) await require('@electron/asar').createPackage(source, archive)
  }
  await install('0.2.3')
  assert.deepEqual(await probeDshRuntime(options), { executable: app, cli: path.join(archive, modules, 'lib', 'cli.js') })
  fs.renameSync(archive, archive + '.previous')
  await install('0.1.0')
  assert.equal(await probeDshRuntime(options), undefined, 'a stale compatible manifest must not be reused')
})
