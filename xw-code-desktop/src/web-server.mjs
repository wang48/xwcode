// Static server and reverse proxy for the embedded desktop console.
//
// Adapted from xw-code-web/app/server/serve.mjs (MIT) so the
// desktop app can serve the built SPA at the SAME ORIGIN as the Relay Server:
//
//   BrowserWindow ── http://127.0.0.1:<WEB_PORT> ──► static SPA
//                                                ├─ /api/*  ─► http://127.0.0.1:<SERVER_PORT>
//                                                ├─ /healthz ─► http://127.0.0.1:<SERVER_PORT>
//                                                └─ /ws/*   ─► WebSocket upgrade passthrough
//
// The Relay accepts a single Web origin. In all-address mode the proxy validates
// each browser origin against the local socket before forwarding it as the Relay origin.
//
// Env:
//   HOST          bind address (default 127.0.0.1)
//   PORT          listen port (default 8080; desktop passes a free port)
//   BACKEND       Relay Server origin (default http://127.0.0.1:18080)
//   XW_CODE_RELAY_ORIGIN  canonical Web origin when listening on all IPv4 addresses
//   STATIC_ROOT   built SPA directory (default ./web-dist)
//   XW_CODE_INSTANCE_KIND  "preview" identifies this instance to its own Web clients
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import webPort from './web-port.cjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST = process.env.HOST ?? '127.0.0.1'
const PORT = Number(process.env.PORT ?? 8080)
const BACKEND = new URL(process.env.BACKEND ?? 'http://127.0.0.1:18080')
const STATIC_ROOT = path.resolve(process.env.STATIC_ROOT ?? path.join(HERE, 'web-dist'))
const BACKEND_HOST = BACKEND.hostname
const BACKEND_PORT = Number(BACKEND.port || 80)
const RELAY_ORIGIN = process.env.XW_CODE_RELAY_ORIGIN

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
}

const proxyAgent = new http.Agent({ keepAlive: true, maxSockets: 64 })

const isApiPath = pathname =>
  pathname.startsWith('/api/') || pathname === '/healthz' || pathname === '/health'

function proxyHttp(req, res, origin, pathname) {
  const headers = { ...req.headers, host: BACKEND.host }
  if (origin && headers.origin) headers.origin = RELAY_ORIGIN
  const adaptDirectory = origin && origin !== RELAY_ORIGIN && req.method === 'GET' && pathname === '/api/v1/account/devices'
  if (adaptDirectory) delete headers['accept-encoding']
  const upstream = http.request(
    { host: BACKEND_HOST, port: BACKEND_PORT, method: req.method, path: req.url, headers, agent: proxyAgent },
    async up => {
      if (req.url === '/healthz') up.headers['x-dsh-lan'] = HOST === '127.0.0.1' ? 'disabled' : 'enabled'
      if (adaptDirectory && up.statusCode === 200) {
        try {
          const chunks = []
          for await (const chunk of up) chunks.push(chunk)
          const directory = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          const body = Buffer.from(JSON.stringify({ ...directory, serverUrl: origin }))
          delete up.headers['transfer-encoding']
          res.writeHead(200, { ...up.headers, 'content-length': body.length })
          res.end(body)
        } catch {
          res.writeHead(502).end()
        }
        return
      }
      res.writeHead(up.statusCode ?? 502, up.headers)
      up.pipe(res)
    },
  )
  upstream.setTimeout(300_000, () => upstream.destroy(new Error('upstream timeout')))
  upstream.on('error', err => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'BAD_GATEWAY', message: String(err.message || err) } }))
  })
  req.pipe(upstream)
}

function serveStatic(req, res) {
  const pathname = decodeURIComponent(new URL(req.url, 'http://app.local').pathname)
  const candidate = path.resolve(STATIC_ROOT, '.' + pathname)
  if (candidate !== STATIC_ROOT && !candidate.startsWith(STATIC_ROOT + path.sep)) {
    res.writeHead(403)
    res.end('forbidden')
    return
  }
  const resolve = p => {
    try {
      const st = fs.statSync(p)
      if (st.isFile()) return { file: p, size: st.size }
      const idx = path.join(p, 'index.html')
      const ist = fs.statSync(idx)
      return { file: idx, size: ist.size }
    } catch {
      return undefined
    }
  }
  let hit = resolve(candidate)
  if (hit === undefined && !path.extname(pathname) && !pathname.startsWith('/assets/')) {
    hit = resolve(path.join(STATIC_ROOT, 'index.html'))
  }
  if (hit === undefined) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  if (process.env.XW_CODE_INSTANCE_KIND === 'preview' && hit.file === path.join(STATIC_ROOT, 'index.html')) {
    fs.readFile(hit.file, 'utf8', (error, html) => {
      if (error) {
        res.writeHead(500).end()
        return
      }
      // Profiles may serve exactly the same build. Mark the uncached SPA entry
      // from this process while leaving the immutable assets shared.
      const body = html.replace(/<html\b/i, '<html data-xw-instance="preview"')
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
      res.end(body)
    })
    return
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(hit.file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': hit.size,
    'cache-control': hit.file.endsWith('index.html') ? 'no-store'
      : /^\/assets\/.+-[\w-]{8,}\.[\w.]+$/.test(pathname) ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  fs.createReadStream(hit.file).on('error', () => res.destroy()).pipe(res)
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://app.local').pathname
  const api = isApiPath(pathname)
  const origin = webPort.requestOrigin(req, RELAY_ORIGIN, !api && !pathname.startsWith('/ws/'))
  if (origin === null) { res.writeHead(403).end(); return }
  if (api) proxyHttp(req, res, origin, pathname)
  else serveStatic(req, res)
})

server.on('upgrade', (req, socket, head) => {
  const origin = webPort.requestOrigin(req, RELAY_ORIGIN)
  const pathname = new URL(req.url, 'http://app.local').pathname
  if (origin === null || !pathname.startsWith('/ws/')) {
    socket.destroy()
    return
  }
  const upstream = net.connect(BACKEND_PORT, BACKEND_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    const raw = req.rawHeaders
    for (let i = 0; i < raw.length; i += 2) {
      const value = origin && raw[i].toLowerCase() === 'origin' ? RELAY_ORIGIN : raw[i + 1]
      lines.push(`${raw[i]}: ${value}`)
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n')
    if (head.length > 0) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
  upstream.on('error', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
  upstream.on('close', () => socket.destroy())
})

server.on('error', err => {
  console.error(`[web] listen error: ${err.message}`)
  process.exitCode = 1
})

let stopping = false
const shutdown = signal => {
  if (stopping) return
  stopping = true
  console.log(`[web] shutting down (${signal})`)
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref()
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

server.listen(PORT, HOST, () => {
  console.log(`[web] listening on http://${HOST}:${server.address().port}`)
  console.log(`[web]   static: ${STATIC_ROOT}`)
  console.log(`[web]   backend: ${BACKEND.href}`)
})
