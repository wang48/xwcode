import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/**
 * The vendored `@dsh-remote/*` sources import sibling modules with `.js`
 * specifiers (they were written for `tsc` output). Vite needs to resolve those
 * specifiers to the `.ts` sources that live next to them.
 */
function tsFromJs(): Plugin {
  return {
    name: 'dsh-remote-ts-from-js',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer === undefined || !source.startsWith('.') || !source.endsWith('.js')) return null
      const base = path.resolve(path.dirname(importer), source.slice(0, -3))
      for (const ext of ['.ts', '.tsx']) {
        if (fs.existsSync(base + ext)) return base + ext
      }
      return null
    },
  }
}

// The self-hosted Server enforces Origin === DSH_SERVER_PUBLIC_URL. In dev the
// browser origin is the Vite dev server (:5173), so the dev proxy rewrites the
// Origin header for REST and WebSocket traffic to the Server's public URL.
const BACKEND = process.env.DSH_SERVER_BACKEND ?? 'http://127.0.0.1:18080'
const PUBLIC_ORIGIN = process.env.DSH_SERVER_PUBLIC_ORIGIN ?? 'http://localhost:8080'

function rewriteOrigin(proxy: { on: (event: string, handler: (req: { setHeader: (k: string, v: string) => void }) => void) => void }): void {
  proxy.on('proxyReq', req => req.setHeader('origin', PUBLIC_ORIGIN))
  proxy.on('proxyReqWs', req => req.setHeader('origin', PUBLIC_ORIGIN))
}

export default defineConfig({
  base: './',
  plugins: [tsFromJs(), react(), {
    name: 'offline-app-shell',
    apply: (_config, env) => env.command === 'build' && env.mode !== 'mobile-connect',
    enforce: 'post',
    // The packaged desktop also opens the built HTML without an HTTP server.
    // Hash only the known early theme/reload bootstrap, before caching the shell.
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const boot = html.match(/<script id="xw-boot">([\s\S]*?)<\/script>/)?.[1]
        if (!boot) throw new Error('Missing XW Code boot script')
        const hash = createHash('sha256').update(boot.replace(/\r\n?/g, '\n')).digest('base64')
        const policy = `script-src 'self' 'sha256-${hash}'; script-src-attr 'none'; worker-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'`
        return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }]
      },
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const publicDir = path.join(import.meta.dirname, 'public')
        const icons = ['apple-touch-icon.png', 'favicon.svg', 'manifest.webmanifest', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png']
        const files = Object.keys(bundle).filter(file => file === 'index.html' ||
          (file.startsWith('assets/') && !file.endsWith('.map')))
        if (!files.includes('index.html')) this.error('PWA build is missing index.html')
        const shell = [...files, ...icons].sort().map(file => '/' + file)
        const digest = createHash('sha256')
        for (const url of shell) {
          const file = url.slice(1)
          const entry = bundle[file]
          digest.update(url).update(entry?.type === 'chunk' ? entry.code : entry?.source ?? fs.readFileSync(path.join(publicDir, file)))
        }
        const worker = fs.readFileSync(path.join(import.meta.dirname, 'src/service-worker.js'), 'utf8')
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker
          .replace('__XW_SHELL_FILES__', JSON.stringify(shell))
          .replace('__XW_SHELL_REVISION__', digest.digest('hex').slice(0, 20)) })
      },
    },
  }, {
    name: 'precompress-web-assets',
    apply: 'build',
    // Compress final bytes (including source map references) outside the PWA
    // file list. Browsers and the offline shell keep the original asset URLs.
    async writeBundle({ dir }, bundle) {
      if (!dir) return
      for (const name of Object.keys(bundle)) {
        if (!/^assets\/.+\.(js|css)$/.test(name)) continue
        const file = path.join(dir, name)
        const content = await fs.promises.readFile(file)
        if (content.length < 1024) continue
        const compressed = gzipSync(content, { level: 9 })
        if (compressed.length < content.length) await fs.promises.writeFile(file + '.gz', compressed)
      }
    },
  }, {
    name: 'project-licenses',
    generateBundle() {
      const license = (file: string) => fs.readFileSync(path.join(import.meta.dirname, file), 'utf8').trim()
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD-PARTY-LICENSES.txt',
        source: [
          'XW Code Web', license('LICENSE'),
          'ds-harness-remote (vendored protocol and client libraries)', license('THIRD-PARTY-LICENSES/ds-harness-remote-MIT.txt'),
          'See bundled-licenses.md for the licenses of bundled npm modules.',
        ].join('\n\n') + '\n',
      })
    },
  }],
  resolve: {
    alias: {
      '@dsh-remote/protocol': path.resolve(import.meta.dirname, 'src/vendor/protocol/index.ts'),
      '@dsh-remote/crypto': path.resolve(import.meta.dirname, 'src/vendor/crypto/index.ts'),
      '@dsh-remote/webrtc': path.resolve(import.meta.dirname, 'src/vendor/webrtc/index.ts'),
      '@dsh-remote/client-core': path.resolve(import.meta.dirname, 'src/vendor/client-core/index.ts'),
    },
  },
  server: {
    proxy: {
      '/api': { target: BACKEND, changeOrigin: false, configure: rewriteOrigin },
      '/ws': { target: BACKEND, ws: true, changeOrigin: false, configure: rewriteOrigin },
    },
  },
  build: {
    license: { fileName: 'bundled-licenses.md' },
    target: 'es2022',
  },
})
