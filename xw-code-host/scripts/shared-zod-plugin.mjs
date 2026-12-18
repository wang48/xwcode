import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

function manifest(directory) {
  return createRequire(join(directory, 'package.json')).resolve('zod/package.json')
}

function zodVersion(file) {
  const {name, version} = JSON.parse(readFileSync(file, 'utf8'))
  return name === 'zod' && typeof version === 'string' ? version : undefined
}

// Host and the sibling Web protocol sources have independent node_modules.
// Only redirect identical releases. Let esbuild select the package export
// again so zod/v4, ESM imports and CommonJS requires keep their own entries.
export const sharedZodPlugin = {
  name: 'shared-zod',
  setup(api) {
    const root = api.initialOptions.absWorkingDir ?? process.cwd()
    const host = manifest(root)
    const version = zodVersion(host)
    api.onResolve({filter: /^zod(?:\/|$)/}, args => {
      if (!version || !args.resolveDir || args.resolveDir === root) return
      let local
      try { local = manifest(args.resolveDir) }
      catch { return } // Keep esbuild's nodePaths fallback for uninstalled siblings.
      if (local === host || zodVersion(local) !== version) return
      return api.resolve(args.path, {kind:args.kind, resolveDir:root})
    })
  },
}
