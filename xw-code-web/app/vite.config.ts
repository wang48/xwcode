import fs from 'node:fs'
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
    sourcemap: true,
  },
})
