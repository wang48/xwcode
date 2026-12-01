/**
 * Build the standalone Host bundle.
 *
 * Bundles the vendored MIT plugin runtime (compiled dist) together with the
 * MIT @dsh-remote/* protocol sources from the sibling source tree. The output
 * is a single ESM file (dist/standalone.mjs) that runs on plain Node or Electron
 * with ELECTRON_RUN_AS_NODE=1.
 */
import { build } from 'esbuild'
import { existsSync, mkdirSync, copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexUsageLimitPlugin } from './codex-usage-limit-plugin.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const protocolRoot = resolve(root, '..', 'xw-code-web', 'app', 'src', 'vendor')

const pluginRuntime = join(root, 'vendor', 'ds-harness-remote', 'dist')
if (!existsSync(join(pluginRuntime, 'service.js'))) {
  console.error('Missing vendor/ds-harness-remote/dist. Run: node scripts/sync-plugin-runtime.mjs')
  process.exit(1)
}

const nodeModules = join(root, 'node_modules')
const aliases = {
  '@noble/ciphers/chacha': join(nodeModules, '@noble', 'ciphers', 'chacha.js'),
  '@noble/ciphers/webcrypto': join(nodeModules, '@noble', 'ciphers', 'webcrypto.js'),
  '@noble/curves/ed25519': join(nodeModules, '@noble', 'curves', 'ed25519.js'),
  '@noble/hashes/hkdf': join(nodeModules, '@noble', 'hashes', 'hkdf.js'),
  '@noble/hashes/sha256': join(nodeModules, '@noble', 'hashes', 'sha256.js'),
  '@dsh-remote/protocol': join(protocolRoot, 'protocol', 'index.ts'),
  '@dsh-remote/crypto': join(protocolRoot, 'crypto', 'index.ts'),
  '@dsh-remote/webrtc': join(protocolRoot, 'webrtc', 'index.ts'),
  '@dsh-remote/client-core': join(protocolRoot, 'client-core', 'index.ts'),
}

mkdirSync(join(root, 'dist'), { recursive: true })
const result = await build({
  absWorkingDir: root,
  metafile: true,
  entryPoints: [join(root, 'src', 'standalone.ts')],
  outfile: join(root, 'dist', 'standalone.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: ['node20'],
  sourcemap: false,
  legalComments: 'eof',
  nodePaths: [join(root, 'node_modules')],
  alias: aliases,
  external: ['node:*', 'electron'],
  banner: {
    js: '// XW Code Host — MIT. Includes ds-harness-remote and @dsh-remote/* (MIT).\nconst bundleUrl = require("node:url").pathToFileURL(__filename).href;',
  },
  define: { 'import.meta.url': 'bundleUrl' },
  logLevel: 'info',
  plugins: [codexUsageLimitPlugin, {
    name: 'config-shim',
    setup(api) {
      api.onResolve({ filter: /^xw-local-claude-failure$/ }, () => ({ path: join(root, 'src', 'claude-failure.mjs') }))
      api.onLoad({ filter: /[\\/]acp[\\/]adapters[\\/]cursor-process\.js$/ }, ({ path }) => {
        const original = "new CursorAcpError('CURSOR_UPSTREAM_ERROR', safeUpstreamError(value.error))"
        const source = readFileSync(path, 'utf8')
        if (!source.includes(original)) throw new Error('Recheck Claude ACP error handling for the new Host version')
        return { contents: "import { classifyClaudeFailure } from 'xw-local-claude-failure'\n" +
          source.replace(original, "new CursorAcpError(this.options.modelBackend === 'claude' ? classifyClaudeFailure(value.error) : 'CURSOR_UPSTREAM_ERROR', safeUpstreamError(value.error))") }
      })
      // Account for the actual encrypted Host fragment in the shared Relay
      // send budget, including concurrent clients on the same control socket.
      api.onLoad({ filter: /[\\/]server-connection\.js$/ }, ({path}) => {
        const contents = readFileSync(path, 'utf8')
        const wait = 'await waitForRelayCapacity(socket);'
        if (!contents.includes(wait)) throw new Error('Recheck Relay pacing for the new Host version')
        return { contents: contents.replace(wait, 'await waitForRelayCapacity(socket, ciphertext.byteLength);') }
      })
      // The pinned plugin already checks length modulo four. Its repeated-group
      // base64 regexp exhausts V8's stack on camera-sized images.
      api.onLoad({ filter: /[\\/]codex[\\/](?:method-policy|codex-image-codec)\.js$/ }, ({path}) => {
        const original = '/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)'
        const contents = readFileSync(path, 'utf8')
        if (!contents.includes(original)) throw new Error('Recheck Codex image validation for the new Host version')
        return { contents: contents.replace(original, '/^[A-Za-z0-9+/]+={0,2}$/u.test(value)') }
      })
      api.onResolve({ filter: /^\.\/codex\/domain\.js$/ }, args =>
        args.importer === join(pluginRuntime, 'service.js') ? { path: join(root, 'src', 'codex-domain.mjs') } : null)
      api.onResolve({ filter: /^\.\/acp\/gateway\.js$/ }, args =>
        args.importer === join(pluginRuntime, 'service.js') ? { path: join(root, 'src', 'claude-gateway.mjs') } : null)
      api.onResolve({ filter: /\/ds-harness-remote\/dist\/service\.js$/ }, args =>
        args.importer === join(root, 'src', 'standalone.ts') ? { path: join(root, 'src', 'host-runtime.mjs') } : null)
      api.onResolve({ filter: /^\.\/harness-remote-bridge\.js$/ }, args =>
        args.importer === join(pluginRuntime, 'service.js') ? { path: join(root, 'src', 'harness-account-bridge.mjs') } : null)
      api.onResolve({ filter: /(?:^|[\\/])config\.js$/ }, args => {
        if (!args.importer.includes('vendor')) return null
        return { path: join(root, 'src', 'config-shim.ts') }
      })
    },
  }],
})

writeFileSync(join(root, 'dist', 'standalone.mjs'), '// ESM wrapper for the CJS bundle; Electron/Node run this entry.\nimport host from \'./standalone.cjs\'; await host.startHost()\n')
console.log('[build-standalone] dist/standalone.cjs + .mjs built')

copyFileSync(join(root, 'src', 'dsh-host.mjs'), join(root, 'dist', 'dsh-host.mjs'))

const notices = [
  'XW Code Host', readFileSync(join(root, 'LICENSE'), 'utf8').trim(),
  'ds-harness-remote', readFileSync(join(root, 'vendor', 'ds-harness-remote', 'LICENSE'), 'utf8').trim(),
]
const packageDirs = new Set()
for (const input of Object.keys(result.metafile.inputs)) {
  const parts = input.replaceAll('\\', '/').split('/')
  const index = parts.lastIndexOf('node_modules') + 1
  if (!index) continue
  const end = index + (parts[index].startsWith('@') ? 2 : 1)
  packageDirs.add(resolve(root, parts.slice(0, end).join('/')))
}
for (const dir of [...packageDirs].sort()) {
  const { name, version, commit } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const files = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^(licen[cs]e|copying|notice|copyright)(?:$|[.-])/i.test(entry.name))
    .map(entry => entry.name).sort()
  // Both xterm tarballs omit the monorepo's root license for this revision.
  if (!files.length && ['@xterm/headless', '@xterm/addon-serialize'].includes(name)
    && commit === 'f447274f430fd22513f6adbf9862d19524471c04') {
    notices.push(`${name}@${version}`, readFileSync(join(root, 'THIRD-PARTY-LICENSES', 'xterm-MIT.txt'), 'utf8').trim())
    continue
  }
  if (!files.length) throw new Error(`Review distribution license for ${name}@${version}`)
  notices.push(`${name}@${version}`, ...files.map(file => readFileSync(join(dir, file), 'utf8').trim()))
}
writeFileSync(join(root, 'dist', 'THIRD-PARTY-LICENSES.txt'), notices.join('\n\n') + '\n')
