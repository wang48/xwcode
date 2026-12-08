import { copyFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The upstream Relay ships compiled ES modules and has no route registration
// API. Attach the directory and Web Push routes inside its existing Origin,
// authentication and rate-limit boundary.
const anchor = "if (method === 'GET' && path === '/api/v1/account/devices') {"
const directoryImport = "import { removeOfflineHost } from './xw-host-directory.mjs';"
const pushImport = "import { pushRoute } from './xw-web-push.mjs';"
const pushHandler = `if (path.startsWith('/api/v1/push/')) {
            const device = deviceAuth(req).descriptor;
            if (path === '/api/v1/push/events') rate('push:' + device.deviceId, 60);
            const result = await pushRoute(store, url, method, path, device, () => body(req));
            res.setHeader('Cache-Control', 'no-store');
            json(res, 200, result);
            return;
        }
        `
const handler = `const removeMatch = method === 'DELETE' && /^\\/api\\/v1\\/account\\/hosts\\/([^/]+)$/.exec(path);
        if (removeMatch) {
            accountAuth(req);
            removeOfflineHost(store, gateway, removeMatch[1]);
            json(res, 200, { status: 'removed' });
            return;
        }
        `

export function prepareHostDirectory(relayDist, packages = fileURLToPath(new URL('../node_modules/', import.meta.url))) {
  const serverFile = join(relayDist, 'server.js')
  let source = readFileSync(serverFile, 'utf8')
  if (source.split(anchor).length !== 2) {
    throw new Error('The Relay account directory changed. Check its compatibility before packaging.')
  }
  copyFileSync(new URL('host-directory.mjs', import.meta.url), join(relayDist, 'xw-host-directory.mjs'))
  copyFileSync(new URL('web-push.mjs', import.meta.url), join(relayDist, 'xw-web-push.mjs'))
  for (const name of ['@block65/webcrypto-web-push', 'uint8array-extras']) {
    cpSync(join(packages, name), join(relayDist, '../node_modules', name), { recursive: true, dereference: true })
  }
  if (!source.includes(directoryImport)) {
    source = directoryImport + '\n' + source.replace(anchor, () => handler + anchor)
  }
  if (!source.includes(pushImport)) source = pushImport + '\n' + source.replace(anchor, () => pushHandler + anchor)
  writeFileSync(serverFile, source)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  prepareHostDirectory(resolve(process.argv[2]), process.argv[3])
}
