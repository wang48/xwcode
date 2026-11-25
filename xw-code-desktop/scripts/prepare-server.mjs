#!/usr/bin/env node
// Prepare the desktop runtime: extract the MIT Relay Server from the official
// container image and copy the built Web console into ./resources.
//
//   resources/
//     server/dist/main.js         <- docker cp <image>:/app/dist
//     server/node_modules/        <- docker cp <image>:/app/node_modules
//     server/package.json         <- docker cp <image>:/app/package.json ("type":"module")
//     web/                        <- ../xw-code-web/app/dist
//     web-server.mjs              <- ../src/web-server.mjs (copy of serve.mjs logic)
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

const IMAGE = process.env.DSH_SERVER_IMAGE ?? 'ghcr.io/liguobao/ds-harness-remote/server@sha256:0ff0f2b6569c5919c1c6c21d9d2dbcc13f86e6caf3cf5962cc030838088c729f'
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
    containerId = docker(['create', IMAGE])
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

// ---------------------------------------------------------------------------
// Windows-safe extraction.
//
// The image is built with pnpm, so /app/node_modules contains hundreds of
// relative symlinks (including inside .pnpm). `docker cp` (and tar extraction)
// creates real symlinks on the host, which Windows refuses without Developer Mode
// or an elevated account. Instead:
//   1. record every symlink (<relative path>\t<target>) inside the container
//   2. delete the symlinks inside the container's writable layer
//   3. docker cp the now symlink-free tree (files only)
//   4. recreate the links on the host as NTFS junctions (no admin needed) or, for
//      file links, as regular copies
// Node follows junctions transparently, so module resolution behaves exactly like
// the original pnpm layout while remaining ~38 MB instead of a dereferenced copy.
// ---------------------------------------------------------------------------
function recreateSymlinks(linksText, nodeModulesRoot) {
  let junctions = 0
  let copies = 0
  let failed = 0
  for (const line of linksText.split(/\r?\n/u)) {
    if (!line.trim()) continue
    const tab = line.indexOf('\t')
    if (tab <= 0) continue
    const relative = line.slice(0, tab)
    const rawTarget = line.slice(tab + 1)
    if (!relative || !rawTarget) continue
    const linkPath = path.join(nodeModulesRoot, relative)
    const absoluteTarget = rawTarget.startsWith('/')
      ? path.join(SERVER_DIR, rawTarget.replace(/^\/app\//u, ''))
      : path.resolve(path.dirname(linkPath), rawTarget)
    if (!(absoluteTarget === SERVER_DIR || absoluteTarget.startsWith(SERVER_DIR + path.sep))) {
      warn(`skipping link outside resources: ${relative} -> ${rawTarget}`)
      failed += 1
      continue
    }
    fs.mkdirSync(path.dirname(linkPath), { recursive: true })
    const isDirectory = fs.existsSync(absoluteTarget) && fs.statSync(absoluteTarget).isDirectory()
    try {
      if (isDirectory) {
        fs.symlinkSync(absoluteTarget, linkPath, 'junction')
        junctions += 1
      } else {
        fs.copyFileSync(absoluteTarget, linkPath)
        copies += 1
      }
    } catch (error) {
      failed += 1
      warn(`could not restore link ${relative}: ${error.message}`)
    }
  }
  log(`restored links as ${junctions} NTFS junctions + ${copies} file copies (${failed} failures)`)
  if (failed > 0) warn(`${failed} links could not be restored; module resolution may be incomplete`)
}

function extractFromDockerWindowsSafe() {
  log('using Windows-safe extraction (pnpm symlinks -> NTFS junctions)')
  let containerId
  try {
    containerId = docker(['create', '--entrypoint', 'sh', IMAGE, '-c', 'sleep 600'])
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
    recreateSymlinks(linksText, path.join(SERVER_DIR, 'node_modules'))
    log(`Server extracted: ${mb(dirSize(SERVER_DIR))}`)
    return { source: 'docker-image-windows-safe', image: IMAGE }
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
  if (hasServer() && !FORCE) {
    log(`Server already prepared (${marker?.source ?? 'unknown'}${marker?.image ? `, ${marker.image}` : ''}); use --force to re-extract`)
    return
  }
  let result
  if (NO_DOCKER) {
    result = copyLocalServer()
  } else {
    const attempts = process.platform === 'win32'
      ? [
          ['windows-safe', extractFromDockerWindowsSafe],
          ['plain', extractFromDocker],
        ]
      : [
          ['plain', extractFromDocker],
          ['windows-safe', extractFromDockerWindowsSafe],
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
  const assets = fs.existsSync(path.join(WEB_DIR, 'assets')) ? fs.readdirSync(path.join(WEB_DIR, 'assets')).length : 0
  log(`Web console copied: ${mb(dirSize(WEB_DIR))} (${assets} asset files) + web-server.mjs`)
}

// Electron Builder may omit npm license files from app.asar. Ship the original
// notices for each installed production dependency alongside the runtime.
function prepareDesktopLicenses() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'))
  const texts = []
  for (const [relative, dependency] of Object.entries(lock.packages)) {
    if (!relative || dependency.dev) continue
    const directory = path.join(ROOT, relative)
    if (dependency.optional && !fs.existsSync(directory)) continue
    const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
    const notices = fs.readdirSync(directory).filter(name => /^(?:licen[cs]e|copying|notice)(?:$|[._-])/i.test(name)).sort()
    if (!notices.length) fail(`Missing npm license text for ${pkg.name}@${pkg.version}`)
    texts.push([pkg.name + '@' + pkg.version, ...notices.map(name => fs.readFileSync(path.join(directory, name), 'utf8'))].join('\n\n'))
  }
  fs.writeFileSync(path.join(RESOURCES, 'desktop-dependencies-LICENSES.txt'), texts.join('\n\n') + '\n')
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
        'Claude support is disabled by default in this open-source build.',
        '',
        'Reason: the Claude ACP adapter depends on @anthropic-ai/claude-agent-sdk,',
        'which is proprietary software ("© Anthropic PBC. All rights reserved.") and',
        'therefore is not redistributed with this installer. Claude Code itself is',
        'also proprietary and must be obtained by the user.',
        '',
        'To enable Claude sessions (user-initiated install):',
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
        ? `Real standalone host prepared (adapter ${adapter.available ? 'available' : 'MISSING → Claude disabled'})`
        : 'Stub host: real standalone host missing (see README-missing.txt); host stays clearly labelled as stub',
  }
  fs.writeFileSync(path.join(HOST_DIR, 'host.json'), JSON.stringify(manifest, null, 2))
  log(
    `Host resources prepared: mode=${mode} size=${mb(dirSize(HOST_DIR))}` +
      (mode === 'real' ? ` adapter=${adapter.available ? 'available' : 'missing'}` : ' (stub placeholder)'),
  )
  return manifest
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
  // The Relay API works without its optional administration SPA. XW Code
  // serves its own Web client, including login and device registration.
  rmrf(path.join(SERVER_DIR, 'dist', 'public'))
  prepareWeb()
  prepareHost()
  prepareDesktopLicenses()
  log('done. Start with: npm run dev (or npm start)')
}

main()
