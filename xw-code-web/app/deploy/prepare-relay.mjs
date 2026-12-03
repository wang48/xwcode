import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The upstream Relay ships compiled ES modules and has no route registration
// API. Insert the account route next to its existing account directory. All
// of the upstream Origin checks, authentication and rate limiting still run.
const anchor = "if (method === 'GET' && path === '/api/v1/account/devices') {"
const directoryImport = "import { removeOfflineHost } from './xw-host-directory.mjs';"
const handler = `const removeMatch = method === 'DELETE' && /^\\/api\\/v1\\/account\\/hosts\\/([^/]+)$/.exec(path);
        if (removeMatch) {
            accountAuth(req);
            removeOfflineHost(store, gateway, removeMatch[1]);
            json(res, 200, { status: 'removed' });
            return;
        }
        `

export function prepareHostDirectory(relayDist) {
  const serverFile = join(relayDist, 'server.js')
  const source = readFileSync(serverFile, 'utf8')
  if (!source.includes(directoryImport) && source.split(anchor).length !== 2) {
    throw new Error('The Relay account directory changed. Check its compatibility before packaging.')
  }
  copyFileSync(new URL('host-directory.mjs', import.meta.url), join(relayDist, 'xw-host-directory.mjs'))
  if (!source.includes(directoryImport)) {
    writeFileSync(serverFile, directoryImport + '\n' + source.replace(anchor, () => handler + anchor))
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  prepareHostDirectory(resolve(process.argv[2]))
}
