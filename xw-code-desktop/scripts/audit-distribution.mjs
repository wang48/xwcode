// Check notices and externally installed agents in prepared and shipped runtimes.
import fs from 'node:fs'
import path from 'node:path'
import { prepareDesktopLicenses } from './desktop-licenses.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const FORBIDDEN = [
  path.join('node_modules', '@anthropic-ai', 'claude-agent-sdk'),
  path.join('node_modules', '@anthropic-ai', 'claude-code'),
  path.join('node_modules', '@agentclientprotocol', 'claude-agent-acp'),
]

function notice(directory, name) {
  return fs.readFileSync(path.join(directory, name), 'utf8').replace(/\s+/g, ' ').trim()
}

function requireNotice(directory, name, ...parts) {
  const text = notice(directory, name)
  if (!parts.every(part => text.includes(part))) {
    throw new Error(`Incomplete attribution in ${path.join(directory, name)}`)
  }
}

const upstreamMIT = notice(ROOT, '../xw-code-host/vendor/ds-harness-remote/LICENSE')
const projectMIT = notice(ROOT, 'LICENSE')

function inspect(root, requireRuntime) {
  if (requireRuntime) {
    const required = ['server/dist/main.js', 'server/dist/xw-local-relay.mjs', 'server/dist/xw-host-directory.mjs', 'server/dist/xw-web-push.mjs',
      'server/node_modules/@block65/webcrypto-web-push/LICENSE.md', 'server/node_modules/uint8array-extras/license',
      'server/package.json', 'server/node_modules/ws/LICENSE', 'server/node_modules/ws/package.json', 'web/index.html',
      'web/assets', 'web-server.mjs', 'static.mjs', 'web-port.cjs', 'host/host.json', 'host/dsh-host.mjs', 'host/standalone.cjs', 'host/standalone.mjs',
      'web/bundled-licenses.md', 'web/THIRD-PARTY-LICENSES.txt', 'host/THIRD-PARTY-LICENSES.txt', 'desktop-dependencies-LICENSES.txt']
    const missing = required.filter(file => !fs.existsSync(path.join(root, file)))
    if (missing.length) throw new Error(`Incomplete runtime in ${root}: ${missing.join(', ')}. Build the Host and Web, then run npm run prepare.`)
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'host/host.json'), 'utf8'))
    if (manifest.mode !== 'real' || manifest.entry !== 'standalone.mjs') throw new Error('Release builds require the real Host.')
    if (manifest.adapter?.bundled !== false) throw new Error('Release builds require a separately installed Claude adapter.')
    if (fs.existsSync(path.join(root, 'server/dist/public'))) throw new Error('Unexpected upstream Relay administration UI in runtime')
    requireNotice(root, 'web/THIRD-PARTY-LICENSES.txt', projectMIT, upstreamMIT)
    requireNotice(root, 'host/THIRD-PARTY-LICENSES.txt', projectMIT, upstreamMIT)
    requireNotice(root, 'web/bundled-licenses.md', '## react -', 'Permission is hereby granted')
    requireNotice(root, 'desktop-dependencies-LICENSES.txt', notice(ROOT, 'node_modules/jsqr/LICENSE'), 'qrcode@')
  }
  if (fs.existsSync(path.join(root, 'host/agent-runtime'))) throw new Error('Unexpected bundled agent runtime')
  scanDirectories(root, requireRuntime)
}

function scanDirectories(root, checkPortableLinks = false) {
  const runtimeRoot = checkPortableLinks ? fs.realpathSync(root) : undefined
  const modules = path.join(root, 'server', 'node_modules') + path.sep
  const web = JSON.parse(fs.readFileSync(path.join(ROOT, '../xw-code-web/app/package.json'), 'utf8'))
  const directories = [root]
  while (directories.length) {
    const dir = directories.pop()
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.name === 'package.json' && dir.startsWith(modules) && dir.endsWith(path.join('node_modules', 'ws')) &&
          JSON.parse(fs.readFileSync(full, 'utf8')).version !== web.dependencies.ws) {
        throw new Error(`Relay ws does not match the pinned Web package: ${full}`)
      }
      if (FORBIDDEN.some(suffix => full.endsWith(path.sep + suffix))) throw new Error(`Forbidden proprietary package: ${full}`)
      if (runtimeRoot && entry.isSymbolicLink()) {
        const target = fs.readlinkSync(full)
        if (path.isAbsolute(target) || !fs.realpathSync(full).startsWith(runtimeRoot + path.sep)) {
          throw new Error(`Runtime dependency link is not portable: ${full} -> ${target}`)
        }
      }
      if (entry.isDirectory()) directories.push(full)
    }
  }
}

export function beforePack() {
  prepareDesktopLicenses(ROOT)
  inspect(path.join(ROOT, 'resources'), true)
}

async function inspectUnpacked(appDir) {
  const isMac = appDir.endsWith('.app')
  const resources = isMac ? path.join(appDir, 'Contents', 'Resources') : path.join(appDir, 'resources')
  requireNotice(resources, 'licenses/LICENSE', projectMIT)
  requireNotice(resources, 'licenses/ds-harness-remote-LICENSE', upstreamMIT)
  requireNotice(resources, 'licenses/THIRD-PARTY-NOTICES.md', 'liguobao/ds-harness-remote')
  requireNotice(isMac ? resources : appDir, 'LICENSE.electron.txt', notice(ROOT, 'node_modules/electron/LICENSE'))
  requireNotice(isMac ? resources : appDir, 'LICENSES.chromium.html', 'Chromium software', 'Copyright')
  inspect(path.join(resources, 'resources'), true)
  const loose = path.join(resources, 'app.asar.unpacked')
  if (fs.existsSync(loose)) scanDirectories(loose)
  const { listPackage } = await import('@electron/asar')
  const files = listPackage(path.join(resources, 'app.asar')).map(file => file.replaceAll('\\', '/'))
  for (const file of ['host-rtc.cjs', 'host-rtc-preload.cjs', 'host-sharing.cjs', 'desktop-peer.cjs', 'claude-native-session.cjs',
    'claude-desktop-consent.cjs', 'renderer-permissions.cjs', 'windows-agent-runtime.cjs', 'server-manager.html',
    'settings-theme.js', 'server-manager.js', 'settings-start.js']) {
    if (!files.includes('/src/' + file)) throw new Error(`Missing packaged desktop file: ${file}`)
  }
  const isWindows = fs.existsSync(path.join(appDir, 'XW Code.exe'))
  if (isWindows) {
    const binary = files.find(file => /^\/node_modules\/@koromix\/koffi-win32-[^/]+\/[^/]+\/koffi\.node$/.test(file))
    if (!binary || !fs.existsSync(path.join(loose, binary))) throw new Error('Missing unpacked Windows taskbar badge binary')
    requireNotice(path.join(resources, 'resources'), 'desktop-dependencies-LICENSES.txt', notice(ROOT, 'node_modules/koffi/LICENSE.txt'))
  } else if (files.some(file => /^\/node_modules\/(?:koffi\/|@koromix\/koffi-)/.test(file))) {
    throw new Error('Windows taskbar badge dependency included on a different platform')
  }
  for (const file of files) {
    const normalized = path.normalize(file)
    if (FORBIDDEN.some(suffix => normalized.endsWith(path.sep + suffix))) {
      throw new Error(`Forbidden proprietary package in app.asar: ${file}`)
    }
  }
}

// Scan both the prepared workspace and the runtime actually shipped by builder.
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const expected = process.argv.includes('--require-resources')
  const prepared = path.join(ROOT, 'resources')
  if (process.argv[2] === '--unpacked') {
    const build = process.argv[3]
    if (!build) throw new Error('Supply the unpacked application directory after --unpacked')
    await inspectUnpacked(path.resolve(build))
    console.log('[audit] OK: unpacked application runtime checked')
  } else {
    if (expected || fs.existsSync(prepared)) {
      inspect(prepared, expected)
      console.log('[audit] OK: prepared resources checked')
    } else {
      console.log('[audit] SKIPPED: no prepared resources exist')
    }
    const release = path.join(ROOT, 'release')
    if (!expected && fs.existsSync(release)) scanDirectories(release)
  }
}
