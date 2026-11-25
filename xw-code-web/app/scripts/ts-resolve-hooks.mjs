/**
 * Node module resolve hook for the offline smoke test.
 *
 * The browser build resolves `@dsh-remote/*` through Vite aliases/tsconfig
 * paths, and the `src/lib` + vendored sources import siblings with `.js`
 * specifiers that resolve to `.ts`. Node's built-in type stripping understands
 * neither, so this test-only hook:
 *   - maps the four `@dsh-remote/*` packages to the vendored sources, and
 *   - maps `./x.js` / `../x.js` to the sibling `x.ts` when it exists.
 *
 * Loaded by `scripts/smoke-lib.mjs` via `module.register()`; never part of the
 * browser build.
 */
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const vendorRoot = new URL('../src/vendor/', import.meta.url)
const vendoredPackages = {
  '@dsh-remote/protocol': 'protocol/index.ts',
  '@dsh-remote/crypto': 'crypto/index.ts',
  '@dsh-remote/webrtc': 'webrtc/index.ts',
  '@dsh-remote/client-core': 'client-core/index.ts',
}

export async function resolve(specifier, context, nextResolve) {
  const vendored = vendoredPackages[specifier]
  if (vendored !== undefined) {
    return { url: new URL(vendored, vendorRoot).href, shortCircuit: true }
  }
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL !== undefined) {
    const candidate = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL)
    if (candidate.protocol === 'file:' && existsSync(fileURLToPath(candidate))) {
      return { url: candidate.href, shortCircuit: true }
    }
  }
  return nextResolve(specifier, context)
}
