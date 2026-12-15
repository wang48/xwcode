const fs = require('node:fs')
const path = require('node:path')
const execFile = require('node:util').promisify(require('node:child_process').execFile)

const executableName = 'DeepSeek Harness.exe'

function officialCli(modules, name, entry) {
  const packageDir = path.join(modules, '@deepseek-ai', name)
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))
    const cli = path.join(packageDir, 'lib', entry)
    if (manifest.name !== '@deepseek-ai/' + name || !fs.statSync(cli).isFile()) return
    // The upstream Remote plugin requires the 0.2 gateway. Older launchers
    // can open a local web page but cannot expose its sessions to Remote.
    const version = /^(\d+)\.(\d+)\.\d+(?:[-+]|$)/.exec(manifest.version)
    if (!version || (Number(version[1]) === 0 && Number(version[2]) < 2)) return
    return cli
  } catch { /* Incomplete or removed installation. */ }
}

function shortcutDirectories({ readShortcutLink, desktop, env = process.env }) {
  const installations = new Set()
  const startMenus = [env.APPDATA, env.ProgramData].filter(Boolean)
    .map(root => path.join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))
  for (const directory of [...startMenus, desktop].filter(Boolean)) {
    const shortcut = path.join(directory, 'DeepSeek Harness.lnk')
    if (!readShortcutLink || !fs.existsSync(shortcut)) continue
    try {
      const { target } = readShortcutLink(shortcut)
      if (path.isAbsolute(target) && path.basename(target).toLowerCase() === executableName.toLowerCase()) {
        installations.add(path.dirname(target))
      }
    } catch { /* A shortcut can outlive the app. */ }
  }

  return [...installations]
}

function resolveWindowsDshRuntime(options) {
  const { home, env = process.env, shortcuts = shortcutDirectories(options) } = options
  const installations = new Set(shortcuts)
  const pathDirs = (env.PATH || '').split(path.delimiter)
    .map(dir => dir.replace(/^"|"$/g, '')).filter(dir => path.isAbsolute(dir))
    .map(dir => path.resolve(dir))
  for (const directory of pathDirs) {
    // The official desktop CLI shim lives in <installation>/resources/runtime/cli/bin.
    if (fs.existsSync(path.join(directory, 'dsh.cmd')) &&
        directory.toLowerCase().endsWith(path.sep + path.join('resources', 'runtime', 'cli', 'bin'))) {
      installations.add(path.resolve(directory, '..', '..', '..', '..'))
    }
  }
  const programs = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')
  if (programs) installations.add(path.join(programs, 'DeepSeek Harness'))
  if (env.ProgramFiles) installations.add(path.join(env.ProgramFiles, 'DeepSeek Harness'))
  for (const installation of installations) {
    const executable = path.join(installation, executableName)
    if (!fs.existsSync(executable)) continue
    const modules = path.join(installation, 'resources', 'app.asar', 'dsh', 'node_modules')
    const cli = officialCli(modules, 'dsh-desktop-host', 'cli.js')
    if (cli) return { executable, cli }
  }

  const npmModules = pathDirs.filter(dir => fs.existsSync(path.join(dir, 'dsh.cmd')))
    .map(dir => path.join(dir, 'node_modules'))
  if (home) npmModules.push(path.join(home, 'profiles', 'node_modules'))
  if (programs) npmModules.push(path.join(programs, 'DSH-Desktop', 'resources', 'app.asar.unpacked', 'node_modules'))
  for (const modules of npmModules) {
    const cli = officialCli(modules, 'dsh', 'bin.js')
    if (cli) return { executable: process.execPath, cli }
  }
}

function resolveMacDshRuntime({ applicationDirs, home, env = process.env }) {
  for (const directory of applicationDirs) {
    const contents = path.join(directory, 'DeepSeek Harness.app', 'Contents')
    const executable = path.join(contents, 'MacOS', 'DeepSeek Harness')
    const modules = path.join(contents, 'Resources', 'app.asar', 'dsh', 'node_modules')
    const cli = officialCli(modules, 'dsh-desktop-host', 'cli.js')
    if (cli && fs.existsSync(executable)) return { executable, cli }
  }

  const modules = (env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir))
    .map(dir => path.resolve(dir, '..', 'lib', 'node_modules'))
  if (home) modules.push(path.join(home, 'profiles', 'node_modules'))
  for (const directory of new Set(modules)) {
    const cli = officialCli(directory, 'dsh', 'bin.js')
    if (cli) return { executable: process.execPath, cli }
  }
}

// Electron caches an open handle to every ASAR read via fs, which can prevent
// Windows from replacing Harness even after the Host exits. Read the manifest
// in a short-lived process so a resumed Host also sees the current archive.
async function probeDshRuntime(options) {
  const { executable = process.execPath, env = process.env, home, applicationDirs } = options
  const shortcuts = process.platform === 'win32' ? shortcutDirectories(options) : undefined
  const { stdout } = await execFile(executable, [__filename, JSON.stringify({ home, applicationDirs, shortcuts })], {
    windowsHide: true, timeout: 10_000, env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
  })
  return JSON.parse(stdout) ?? undefined
}

if (require.main === module) {
  const options = JSON.parse(process.argv[2])
  const runtime = process.platform === 'darwin' ? resolveMacDshRuntime(options) : resolveWindowsDshRuntime(options)
  process.stdout.write(JSON.stringify(runtime ?? null))
}

module.exports = { resolveWindowsDshRuntime, resolveMacDshRuntime, probeDshRuntime }
