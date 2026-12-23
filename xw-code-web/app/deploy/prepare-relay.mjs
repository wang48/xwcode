import { copyFileSync, cpSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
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

// The pinned gateway keys both presence and transport by device ID. Keep one
// presence/audit entry per authenticated device, but route each link through
// the exact socket that requested it. Only sockets from the same client page
// can coexist. Revocation and replacement by another page close the whole set.
const multiHostMarker = '// XW multi-host v1'
function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error(`Incompatible Relay multi-host anchor: ${before}`)
  return source.replace(before, () => after)
}

function prepareGateway(dist) {
  const file = join(dist, 'gateway.js')
  let source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
  const patch = (before, after) => { source = replaceOnce(source, before, after) }
  // The pinned Host treats 4001 as a transient outage. Reserve 4004 for
  // actual revocation and 4002 for a single credential refresh. In particular,
  // a failed Host hello must not get an RPC error frame before hello.ack.
  if (!source.includes('// XW Host authorization close codes')) {
    patch("peer.ws.close(code === 'CONNECTION_REPLACED' ? 4003 : 4001, code);",
      `// XW Host authorization close codes
            const auth = peer.role === 'host' && code === 'AUTH_INVALID';
            const revoked = auth && this.store.state.devices[peer.id]?.revoked;
            peer.ws.close(code === 'CONNECTION_REPLACED' ? 4003 : revoked ? 4004 : auth ? 4002 : 4001,
                revoked ? 'DEVICE_REVOKED' : code);`)
    patch("state = 'closing';\n                clearDeadline();\n                if (ws.readyState === WebSocket.OPEN) {",
      `state = 'closing';
                clearDeadline();
                if (!peer && frame?.type === 'hello' && frame.payload?.role === 'host' &&
                    ['AUTH_INVALID', 'TOKEN_EXPIRED', 'DEVICE_REVOKED'].includes(code)) {
                    ws.close(code === 'DEVICE_REVOKED' ? 4004 : 4002, code);
                    terminateSoon(ws);
                    return;
                }
                if (ws.readyState === WebSocket.OPEN) {`)
  }
  if (source.includes(multiHostMarker)) {
    writeFileSync(file, source)
    return
  }
  patch('peers = new Map();', `peers = new Map(); ${multiHostMarker}
    sockets = new Set();`)
  patch('for (const peer of this.peers.values())', 'for (const peer of this.sockets)')
  patch("this.disconnect(device.deviceId, 'CONNECTION_REPLACED');", `const group = device.role === 'client' && p.capabilities.find(c => /^xw\\.multi-host\\.v1\\.[0-9a-f-]{36}$/.test(c));
                    if (!group || group !== this.peers.get(device.deviceId)?.group)
                        this.disconnect(device.deviceId, 'CONNECTION_REPLACED');`)
  patch('this.peers.set(peer.id, peer);', `peer.group = group;
                    this.sockets.add(peer);
                    const first = !this.peers.has(peer.id);
                    if (first) this.peers.set(peer.id, peer);`)
  // The desktop history also infers logins from persisted lastSeenAt. A second
  // channel is still the same login, even after the Relay process restarts.
  patch('this.store.touch(peer.id, p.clientVersion, p.harnessVersion);',
    'if (first) this.store.touch(peer.id, p.clientVersion, p.harnessVersion);')
  patch("this.logger.info('ws_hello_authenticated'", "if (first) this.logger.info('ws_hello_authenticated'")
  patch('this.peers.get(peer.id) === peer', 'this.sockets.has(peer)')
  patch('this.peers.get(peer.id) !== peer', '!this.sockets.has(peer)')
  // Heartbeat, backpressure, close and malformed frames affect one socket.
  if (source.split('this.disconnect(peer.id,').length !== 5) throw new Error('Incompatible Relay disconnect paths')
  source = source.replaceAll('this.disconnect(peer.id,', 'this.disconnectPeer(peer,')
  patch(`const peer = this.peers.get(id);
        this.peers.delete(id);
        for (const link of this.links.values())
            if (link.host === id || link.client === id)
                this.drop(link, code);
        if (!peer)
            return;`, `for (const peer of this.sockets)
            if (peer.id === id) this.disconnectPeer(peer, code);
    }
    disconnectPeer(peer, code) {
        if (!this.sockets.delete(peer)) return;
        const id = peer.id;
        const remaining = [...this.sockets].find(socket => socket.id === id);
        if (remaining) this.peers.set(id, remaining);
        else this.peers.delete(id);
        for (const link of this.links.values())
            if (link.host === id || link.clientPeer === peer) this.drop(link, code);`)
  patch("this.logger.info('ws_peer_disconnected'", "if (!remaining) this.logger.info('ws_peer_disconnected'")
  patch('const p = this.peers.get(id);', 'const p = id === link.host ? this.peers.get(id) : this.sockets.has(link.clientPeer) && link.clientPeer;')
  patch('old.client === peer.id || (old.host === host.id && !modernHost(host.version))',
    'old.clientPeer === peer || (old.host === host.id && (old.client === peer.id || !modernHost(host.version)))')
  patch('client: peer.id,', 'client: peer.id, clientPeer: peer,')
  patch('link.host === peer.id || link.client === peer.id', 'link.host === peer.id || link.clientPeer === peer')
  patch('peer.id !== link.host && peer.id !== link.client', 'peer.id !== link.host && peer !== link.clientPeer')
  patch('const other = this.peers.get(otherId);', 'const other = peer.id === link.host ? link.clientPeer : this.peers.get(otherId);')
  writeFileSync(file, source)
}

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
  // The pinned image still resolves ws 8.21.3. Update its local pnpm target
  // as well as ordinary extracted directories, without following external links.
  const modules = realpathSync(join(relayDist, '../node_modules'))
  const targets = new Set([realpathSync(join(modules, 'ws'))])
  // A dereferenced Windows archive contains two independent copies.
  const stored = join(modules, '.pnpm/ws@8.21.3/node_modules/ws')
  if (existsSync(stored)) targets.add(realpathSync(stored))
  for (const ws of targets) {
    if (!ws.startsWith(modules + sep)) throw new Error('Relay ws package is outside its runtime')
    cpSync(join(packages, 'ws'), ws, { recursive: true, dereference: true })
  }
  if (!source.includes(directoryImport)) {
    source = directoryImport + '\n' + source.replace(anchor, () => handler + anchor)
  }
  if (!source.includes(pushImport)) source = pushImport + '\n' + source.replace(anchor, () => pushHandler + anchor)
  prepareGateway(relayDist)
  if (!source.includes('multiHost: true')) {
    source = replaceOnce(source, '{ items, nextCursor: null }', '{ items, nextCursor: null, multiHost: true }')
  }
  if (!source.includes('webRtcEnabled: capabilities.some')) {
    source = replaceOnce(source, 'return item;', `const capabilities = gateway.peers.get(item.deviceId)?.capabilities ?? [];
                return { ...item, webRtcEnabled: capabilities.some(c => ['transport.lan', 'transport.p2p', 'transport.turn'].includes(c)) };`)
  }
  writeFileSync(serverFile, source)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  prepareHostDirectory(resolve(process.argv[2]), process.argv[3])
}
