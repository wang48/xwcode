#!/usr/bin/env node
// Prepare the desktop runtime: extract the MIT Relay Server from the official
// container image and copy the built Web console into ./resources.
//
//   resources/
//     server/dist/main.js         <- docker cp <image>:/app/dist
//     server/node_modules/        <- docker cp <image>:/app/node_modules
//     server/package.json         <- docker cp <image>:/app/package.json ("type":"module")
//     web/                        <- ../xw-code-web/app/dist
//     web-server.mjs              <- ../src/web-server.mjs
//     static.mjs                  <- shared Web/desktop static asset handler
//
// Why Docker: the Server is distributed as a container (no npm package, no DB), and
// the image already contains the exact production node_modules. This keeps the
// desktop build reproducible without rebuilding the Server from source.
//
// Flags / env:
//   --force              re-extract even if resources/server already exists
//   --no-docker          skip Docker and use a local Server build (see DSH_SERVER_LOCAL)
//   --build-web          rebuild the local Web app before copying it (unless DSH_WEB_DIST is supplied)
//   DSH_SERVER_IMAGE     image reference (default ghcr.io/liguobao/ds-harness-remote/server@sha256:0ff0f2b6569c5919c1c6c21d9d2dbcc13f86e6caf3cf5962cc030838088c729f)
//   DSH_SERVER_LOCAL     local Server package dir fallback (default ../ds-harness-remote/repo/apps/server)
//   DSH_WEB_DIST         built SPA dir (default ../xw-code-web/app/dist)
//
// Running `npm install` also runs the `prepare` lifecycle script; that run is a no-op
// (it skips extraction) so installs never require Docker.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareHostDirectory } from '../../xw-code-web/app/deploy/prepare-relay.mjs'
import { prepareDesktopLicenses } from './desktop-licenses.mjs'
import { prepareLoginAccount } from './prepare-login-account.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RESOURCES = path.join(ROOT, 'resources')
const SERVER_DIR = path.join(RESOURCES, 'server')
const WEB_DIR = path.join(RESOURCES, 'web')
const WEB_SERVER_OUT = path.join(RESOURCES, 'web-server.mjs')
const WEB_SERVER_SRC = path.join(ROOT, 'src', 'web-server.mjs')
const MARKER = path.join(RESOURCES, '.prepared.json')
const HOST_DIR = path.join(RESOURCES, 'host')
const AGENT_RUNTIME_DIR = path.join(HOST_DIR, 'agent-runtime', 'node_modules')
const STUB_HOST_SRC = path.join(ROOT, 'scripts', 'stub-host.mjs')

const DEFAULT_IMAGE = 'ghcr.io/liguobao/ds-harness-remote/server@sha256:0ff0f2b6569c5919c1c6c21d9d2dbcc13f86e6caf3cf5962cc030838088c729f'
const IMAGE = process.env.DSH_SERVER_IMAGE ?? DEFAULT_IMAGE
// The pinned image is amd64-only. The desktop consumes its JS files on every
// architecture; custom images retain Docker's configured platform selection.
const imagePlatform = IMAGE === DEFAULT_IMAGE ? ['--platform', 'linux/amd64'] : []
const WEB_DIST = path.resolve(process.env.DSH_WEB_DIST ?? path.join(ROOT, '..', 'xw-code-web', 'app', 'dist'))
const LOCAL_SERVER = path.resolve(process.env.DSH_SERVER_LOCAL ?? path.join(ROOT, '..', 'ds-harness-remote', 'repo', 'apps', 'server'))
const WEB_APP = path.dirname(WEB_DIST)
// Real standalone host (M3 Phase 2, task-46/47); env override helps E2E testing.
const REAL_HOST = path.resolve(process.env.DSH_HOST_ENTRY ?? path.join(ROOT, '..', 'xw-code-host', 'dist', 'standalone.mjs'))

const flags = new Set(process.argv.slice(2))
const FORCE = flags.has('--force')
const NO_DOCKER = flags.has('--no-docker') || process.env.DSH_SKIP_DOCKER === '1'
const IS_NPM_INSTALL = ['install', 'ci'].includes(process.env.npm_command)

const log = message => console.log(`[prepare] ${message}`)
const warn = message => console.warn(`[prepare] WARN: ${message}`)

function fail(message) {
  console.error(`[prepare] ERROR: ${message}`)
  process.exit(1)
}

function rmrf(target) {
  const resolved = path.resolve(target)
  if (!resolved.startsWith(RESOURCES + path.sep)) fail(`refusing to remove outside resources/: ${resolved}`)
  fs.rmSync(resolved, { recursive: true, force: true })
}

function dirSize(dir) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size
        } catch {
          /* ignore */
        }
      }
    }
  }
  return total
}

const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`

function hasServer() {
  return fs.existsSync(path.join(SERVER_DIR, 'dist', 'main.js'))
}

function readMarker() {
  try {
    return JSON.parse(fs.readFileSync(MARKER, 'utf8'))
  } catch {
    return null
  }
}

function docker(args, options = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim()
}

function extractFromDocker() {
  log(`extracting Server from image ${IMAGE} (this may take a moment)`)
  let containerId
  try {
    containerId = docker(['create', ...imagePlatform, IMAGE])
    log(`created temporary container ${containerId.slice(0, 12)}`)
    rmrf(SERVER_DIR)
    fs.mkdirSync(SERVER_DIR, { recursive: true })
    docker(['cp', `${containerId}:/app/dist`, SERVER_DIR])
    docker(['cp', `${containerId}:/app/node_modules`, path.join(SERVER_DIR, 'node_modules')])
    docker(['cp', `${containerId}:/app/package.json`, path.join(SERVER_DIR, 'package.json')])
    if (!hasServer()) throw new Error('extracted image is missing /app/dist/main.js')
    log(`Server extracted: ${mb(dirSize(SERVER_DIR))}`)
    return { source: 'docker-image', image: IMAGE }
  } catch (error) {
    warn(`Docker extraction failed: ${error.message}`)
    throw error
  } finally {
    if (containerId) {
      try {
        execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' })
      } catch {
        /* ignore */
      }
    }
  }
}

// Docker may reject pnpm's server self-link into /workspace when copying
// /app/node_modules. Record links first and copy only the ordinary files.
// POSIX builds (including Linux-built macOS resources) need relative links so
// the result survives packaging. On Windows an absolute junction would keep
// pointing into the build checkout after the application is moved.
function restoreDependencies(linksText, nodeModulesRoot) {
  let count = 0
  for (const line of linksText.split(/\r?\n/u)) {
    if (!line) continue
    const tab = line.indexOf('\t')
    if (tab < 1) throw new Error('invalid symlink record from Relay image')
    const relative = line.slice(0, tab)
    const rawTarget = line.slice(tab + 1)
    const linkPath = path.resolve(nodeModulesRoot, relative)
    if (!linkPath.startsWith(nodeModulesRoot + path.sep)) throw new Error(`invalid link path: ${relative}`)
    const imageTarget = path.posix.resolve('/app/node_modules', path.posix.dirname(relative), rawTarget)
    if (imageTarget !== '/app' && !imageTarget.startsWith('/app/')) {
      warn(`skipping link outside /app: ${relative} -> ${rawTarget}`)
      continue
    }
    const target = path.resolve(SERVER_DIR, path.posix.relative('/app', imageTarget))
    if (target !== SERVER_DIR && !target.startsWith(SERVER_DIR + path.sep)) {
      throw new Error(`invalid link target: ${rawTarget}`)
    }
    if (process.platform === 'win32') {
      fs.cpSync(target, linkPath, { recursive: true })
    } else {
      fs.symlinkSync(path.relative(path.dirname(linkPath), target), linkPath)
    }
    count += 1
  }
  log(`restored ${count} internal dependencies`)
}

function extractWithLinkRebuild() {
  log('extracting Server files and rebuilding internal pnpm links')
  let containerId
  try {
    containerId = docker(['create', ...imagePlatform, '--entrypoint', 'sh', IMAGE, '-c', 'sleep 600'])
    docker(['start', containerId])
    log(`started temporary container ${containerId.slice(0, 12)}`)
    docker([
      'exec',
      containerId,
      'sh',
      '-c',
      'find /app/node_modules -type l -printf "%P\\t%l\\n" > /tmp/dsh-links.tsv && find /app/node_modules -type l -delete && echo links-ready',
    ])
    const linksText = docker(['exec', containerId, 'cat', '/tmp/dsh-links.tsv'])
    const linkCount = linksText.split(/\r?\n/u).filter(line => line.includes('\t')).length
    log(`recorded ${linkCount} pnpm symlinks inside the image`)
    rmrf(SERVER_DIR)
    fs.mkdirSync(SERVER_DIR, { recursive: true })
    docker(['cp', `${containerId}:/app/dist`, SERVER_DIR])
    docker(['cp', `${containerId}:/app/node_modules`, path.join(SERVER_DIR, 'node_modules')])
    docker(['cp', `${containerId}:/app/package.json`, path.join(SERVER_DIR, 'package.json')])
    if (!hasServer()) throw new Error('extracted image is missing /app/dist/main.js')
    restoreDependencies(linksText, path.join(SERVER_DIR, 'node_modules'))
    log(`Server extracted: ${mb(dirSize(SERVER_DIR))}`)
    return { source: process.platform === 'win32' ? 'docker-image-windows-safe' : 'docker-image-rebuilt-links', image: IMAGE }
  } finally {
    if (containerId) {
      try {
        execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' })
      } catch {
        /* ignore */
      }
    }
  }
}

function copyLocalServer() {
  const dist = path.join(LOCAL_SERVER, 'dist')
  const nodeModules = path.join(LOCAL_SERVER, 'node_modules')
  if (!fs.existsSync(path.join(dist, 'main.js'))) throw new Error(`local Server dist not found: ${dist}`)
  if (!fs.existsSync(nodeModules)) throw new Error(`local Server node_modules not found: ${nodeModules} (build the Server first)`)
  log(`copying local Server from ${LOCAL_SERVER}`)
  rmrf(SERVER_DIR)
  fs.mkdirSync(SERVER_DIR, { recursive: true })
  fs.cpSync(dist, path.join(SERVER_DIR, 'dist'), { recursive: true })
  fs.cpSync(nodeModules, path.join(SERVER_DIR, 'node_modules'), { recursive: true })
  fs.copyFileSync(path.join(LOCAL_SERVER, 'package.json'), path.join(SERVER_DIR, 'package.json'))
  log(`Server copied: ${mb(dirSize(SERVER_DIR))}`)
  return { source: 'local-build' }
}

function prepareServer() {
  const marker = readMarker()
  const needsPortableLinks = process.platform === 'win32'
    ? marker?.source === 'docker-image-rebuilt-links'
    : marker?.source === 'docker-image-windows-safe'
  if (hasServer() && !FORCE && !needsPortableLinks) {
    log(`Server already prepared (${marker?.source ?? 'unknown'}${marker?.image ? `, ${marker.image}` : ''}); use --force to re-extract`)
    return
  }
  let result
  if (NO_DOCKER) {
    result = copyLocalServer()
  } else {
    const attempts = process.platform === 'win32' || IMAGE === DEFAULT_IMAGE
      ? [
          ['rebuild-links', extractWithLinkRebuild],
          ['plain', extractFromDocker],
        ]
      : [
          ['plain', extractFromDocker],
          ['rebuild-links', extractWithLinkRebuild],
        ]
    let lastError
    for (const [name, attempt] of attempts) {
      try {
        result = attempt()
        break
      } catch (error) {
        lastError = error
        warn(`${name} extraction failed: ${error.message}`)
      }
    }
    if (!result) {
      warn('falling back to a local Server build')
      try {
        result = copyLocalServer()
      } catch (fallbackError) {
        fail(
          `${lastError?.message ?? 'docker extraction failed'}\n  fallback also failed: ${fallbackError.message}\n` +
            '  Fix: make sure Docker is running so the image can be extracted (docker pull ' +
            `${IMAGE}), or set DSH_SERVER_IMAGE / DSH_SERVER_LOCAL / DSH_WEB_DIST.`,
        )
      }
    }
  }
  fs.mkdirSync(RESOURCES, { recursive: true })
  fs.writeFileSync(MARKER, JSON.stringify({ ...result, preparedAt: new Date().toISOString() }, null, 2))
}

function buildWebDist() {
  if (!fs.existsSync(path.join(WEB_APP, 'node_modules'))) {
    fail(`Web dependencies not found: ${WEB_APP}\n  Run npm install in that directory, or set DSH_WEB_DIST to an existing dist directory.`)
  }
  log(`Building Web console: npm run build (cwd=${WEB_APP})`)
  const env = {
    ...process.env,
    TEMP: process.env.TEMP ?? path.join(WEB_APP, '.tmp'),
    TMP: process.env.TMP ?? path.join(WEB_APP, '.tmp'),
    npm_config_cache: process.env.npm_config_cache ?? path.join(WEB_APP, '.npm-cache'),
  }
  try {
    const options = { cwd: WEB_APP, env, stdio: 'inherit', windowsHide: true }
    if (process.env.npm_execpath) {
      execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], options)
    } else if (process.platform === 'win32') {
      execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd run build'], options)
    } else {
      execFileSync('npm', ['run', 'build'], options)
    }
  } catch (error) {
    fail(`Web build failed: ${error.message}`)
  }
}

function prepareWeb() {
  const rebuildLocal = flags.has('--build-web') && !process.env.DSH_WEB_DIST
  if (rebuildLocal || !fs.existsSync(path.join(WEB_DIST, 'index.html'))) buildWebDist()
  rmrf(WEB_DIR)
  fs.mkdirSync(WEB_DIR, { recursive: true })
  fs.cpSync(WEB_DIST, WEB_DIR, { recursive: true })
  fs.copyFileSync(WEB_SERVER_SRC, WEB_SERVER_OUT)
  fs.copyFileSync(path.join(ROOT, '..', 'xw-code-web', 'app', 'server', 'static.mjs'), path.join(RESOURCES, 'static.mjs'))
  fs.copyFileSync(path.join(ROOT, 'src', 'web-port.cjs'), path.join(RESOURCES, 'web-port.cjs'))
  const assets = fs.existsSync(path.join(WEB_DIR, 'assets')) ? fs.readdirSync(path.join(WEB_DIR, 'assets')).length : 0
  log(`Web console copied: ${mb(dirSize(WEB_DIR))} (${assets} asset files) + web-server.mjs`)
}

// ---------------------------------------------------------------------------
// Host resources (M5 Phase 2b): real standalone host only.
//
// The Claude ACP adapter (and its @anthropic-ai/claude-agent-sdk dependency) is
// intentionally NOT bundled: the SDK license is © Anthropic PBC, All rights
// reserved, so it must not be redistributed inside this installer. Users install
// the adapter locally (see README-claude-adapter.txt / tray help); the desktop
// shell detects a global/userData adapter at launch and enables Claude then.
// ---------------------------------------------------------------------------
const CLAUDE_ADAPTER_INSTALL = 'npm install -g @agentclientprotocol/claude-agent-acp'

function claudeAdapterResources() {
  rmrf(AGENT_RUNTIME_DIR)
  return {
    bundled: false,
    available: false,
    reason:
      'not bundled: @anthropic-ai/claude-agent-sdk is proprietary (All rights reserved); install the adapter locally instead',
    installCommand: CLAUDE_ADAPTER_INSTALL,
  }
}

function prepareHost() {
  rmrf(HOST_DIR)
  fs.mkdirSync(HOST_DIR, { recursive: true })
  const realHostAvailable = fs.existsSync(REAL_HOST)
  let mode = 'stub'
  let hostFiles = []
  if (realHostAvailable) {
    const distDir = path.dirname(REAL_HOST)
    for (const module of ['host-rtc.cjs', 'host-rtc-preload.cjs', 'host-sharing.cjs', 'desktop-peer.cjs', 'claude-native-session.cjs', 'claude-desktop-consent.cjs']) {
      fs.accessSync(path.join(ROOT, 'src', module), fs.constants.R_OK)
    }
    // Only ship the Host entry and its two runtime modules, even if the build
    // directory also contains a local adapter, maps or developer fixtures.
    hostFiles = ['standalone.mjs', 'standalone.cjs', 'dsh-host.mjs', 'THIRD-PARTY-LICENSES.txt']
    for (const name of hostFiles) {
      const source = name === 'standalone.mjs' ? REAL_HOST : path.join(distDir, name)
      fs.copyFileSync(source, path.join(HOST_DIR, name))
    }
    mode = 'real'
    log(`Host (real) copied from ${distDir}: ${hostFiles.join(', ')}`)
  } else {
    fs.writeFileSync(
      path.join(HOST_DIR, 'README-missing.txt'),
      [
        'Real standalone Host not found:',
        '  expected: xw-code-host/dist/standalone.mjs',
        '',
        'The desktop app therefore runs resources/host/stub-host.mjs — a stub that only',
        'implements /health + /agents and the graceful-shutdown contract, so the host',
        'lifecycle can still be integrated and verified. The tray/pairing UI labels this',
        'mode as "stub 占位 Host", and the stub never opens a relay connection, so it',
        'cannot make a real "本机 Agent" appear online.',
        'Once xw-code-host/dist/standalone.mjs exists, run "npm run prepare" again.',
        'Override the search path with DSH_HOST_ENTRY=<path to standalone.mjs>.',
        '',
      ].join('\n'),
    )
    log(`WARN: real host not found (${REAL_HOST}); prepared stub host for integration testing`)
  }

  const adapter = claudeAdapterResources()
  if (mode === 'real') {
    fs.writeFileSync(
      path.join(HOST_DIR, 'README-claude-adapter.txt'),
      [
        'Claude Desktop Code projects: opt in on the original computer under Settings > My Computers.',
        'Verified sessions are read-only without a supported CLI. A compatible CLI can continue text without tools.',
        '',
        'Reason: the Claude ACP adapter depends on @anthropic-ai/claude-agent-sdk,',
        'which is proprietary software ("© Anthropic PBC. All rights reserved.") and',
        'therefore is not redistributed with this installer. Claude Code itself is',
        'also proprietary and must be obtained by the user.',
        '',
        'For new sessions and tools, install the adapter yourself:',
        `  ${CLAUDE_ADAPTER_INSTALL}`,
        '',
        'Then restart the app. The desktop shell auto-detects the adapter from:',
        '  - DSH_CLAUDE_ACP_ENTRY environment variable',
        '  - userData/host/agent-runtime/node_modules/@agentclientprotocol/claude-agent-acp',
        '  - npm global node_modules',
        '',
        'You also need a locally installed Claude CLI (claude on PATH, or CLAUDE_CODE_EXECUTABLE).',
        'The project does not distribute, resell, or re-license Claude or its SDK.',
        '',
      ].join('\n'),
    )
    log('Claude ACP adapter not bundled (proprietary SDK); runtime install documented in README-claude-adapter.txt')
  }

  fs.copyFileSync(STUB_HOST_SRC, path.join(HOST_DIR, 'stub-host.mjs'))
  const manifest = {
    mode,
    realHostAvailable,
    entry: mode === 'real' ? 'standalone.mjs' : 'stub-host.mjs',
    hostFiles,
    stubHost: 'stub-host.mjs',
    adapter,
    preparedAt: new Date().toISOString(),
    note:
      mode === 'real'
        ? 'Real standalone host prepared. Claude Desktop access is opt-in. New Claude sessions and tools require a local ACP adapter.'
        : 'Stub host: real standalone host missing (see README-missing.txt); host stays clearly labelled as stub',
  }
  fs.writeFileSync(path.join(HOST_DIR, 'host.json'), JSON.stringify(manifest, null, 2))
  log(
    `Host resources prepared: mode=${mode} size=${mb(dirSize(HOST_DIR))}` +
      (mode === 'real' ? ` adapter=${adapter.available ? 'available' : 'missing'}` : ' (stub placeholder)'),
  )
  return manifest
}

// Reuse the pinned Relay's configuration and validation verbatim. Keep its
// standalone entry intact for LAN mode, where the proxy runs separately.
function prepareLocalRelay(dist) {
  const entry = fs.readFileSync(path.join(dist, 'main.js'), 'utf8')
  const parts = entry.split('app.server.listen(')
  if (parts.length !== 2 || !parts[0].includes('const app = createRemoteServer(') ||
      !parts[0].includes('const port = Number(process.env.DSH_SERVER_PORT')) {
    throw new Error('Relay startup changed. Review the loopback server adapter.')
  }
  fs.writeFileSync(path.join(dist, 'xw-local-relay.mjs'), parts[0] + 'export { app, port }\n')
}

function main() {
  if (IS_NPM_INSTALL) {
    log('npm install lifecycle detected — skipping resource extraction (run "npm run prepare")')
    return
  }
  log(`desktop root: ${ROOT}`)
  log(`resources:    ${RESOURCES}`)
  fs.mkdirSync(RESOURCES, { recursive: true })
  prepareServer()
  prepareHostDirectory(path.join(SERVER_DIR, 'dist'))
  prepareLoginAccount(path.join(SERVER_DIR, 'dist'))
  prepareLocalRelay(path.join(SERVER_DIR, 'dist'))
  // The Relay API works without its optional administration SPA. XW Code
  // serves its own Web client, including login and device registration.
  rmrf(path.join(SERVER_DIR, 'dist', 'public'))
  prepareWeb()
  prepareHost()
  prepareDesktopLicenses(ROOT)
  log('done. Start with: npm run dev (or npm start)')
}

main()
