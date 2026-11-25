/**
 * Verification-only Vite config: bundles the transport layer
 * (`src/lib/index.ts`) exactly the way the app build would resolve the vendored
 * `@dsh-remote/*` sources, without going through `index.html`/`src/styles`.
 *
 * Used by the transport-layer owner to prove the vendored protocol stack is
 * browser-bundleable (`node --experimental-strip-types` / `tsc` alone cannot):
 *
 *   cd app
 *   npx vite build --config scripts/vite.lib.config.mjs
 *
 * Output goes to `scripts/.verify-lib/` (git-ignored scratch space). The real
 * deliverable is still `npm run build`, which builds the whole app.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Same `.js` -> `.ts` resolution plugin as `app/vite.config.ts`. */
function tsFromJs() {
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

export default defineConfig({
  root: appRoot,
  configFile: false,
  logLevel: 'info',
  plugins: [tsFromJs()],
  resolve: {
    alias: {
      '@dsh-remote/protocol': path.resolve(appRoot, 'src/vendor/protocol/index.ts'),
      '@dsh-remote/crypto': path.resolve(appRoot, 'src/vendor/crypto/index.ts'),
      '@dsh-remote/webrtc': path.resolve(appRoot, 'src/vendor/webrtc/index.ts'),
      '@dsh-remote/client-core': path.resolve(appRoot, 'src/vendor/client-core/index.ts'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'scripts/.verify-lib',
    emptyOutDir: true,
    sourcemap: false,
    lib: {
      entry: path.resolve(appRoot, 'src/lib/index.ts'),
      formats: ['es'],
      fileName: () => 'lib.js',
    },
    rollupOptions: {
      // The browser provides all of these.
      external: [],
    },
  },
})
