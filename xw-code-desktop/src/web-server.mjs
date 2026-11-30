// Loopback static + reverse proxy for the embedded desktop console.
//
// Adapted from xw-code-web/app/server/serve.mjs (MIT) so the
// desktop app can serve the built SPA at the SAME ORIGIN as the Relay Server:
//
//   BrowserWindow ── http://127.0.0.1:<WEB_PORT> ──► static SPA
//                                                ├─ /api/*  ─► http://127.0.0.1:<SERVER_PORT>
//                                                ├─ /healthz ─► http://127.0.0.1:<SERVER_PORT>
//                                                └─ /ws/*   ─► WebSocket upgrade passthrough
//
// The browser origin must equal the Server's DSH_SERVER_PUBLIC_URL, which is why
// the Server is configured with the WEB origin (not its own internal port).
//
// Env:
//   HOST          bind address (default 127.0.0.1)
//   PORT          listen port (default 8080; desktop passes a free port)
//   BACKEND       Relay Server origin (default http://127.0.0.1:18080)
//   STATIC_ROOT   built SPA directory (default ./web-dist)
//   XW_CODE_INSTANCE_KIND  "preview" identifies this instance to its own Web clients
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST = process.env.HOST ?? '127.0.0.1'
const PORT = Number(process.env.PORT ?? 8080)
const BACKEND = new URL(process.env.BACKEND ?? 'http://127.0.0.1:18080')
const STATIC_ROOT = path.resolve(process.env.STATIC_ROOT ?? path.join(HERE, 'web-dist'))
const BACKEND_HOST = BACKEND.hostname
const BACKEND_PORT = Number(BACKEND.port || 80)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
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

function proxyHttp(req, res) {
  const headers = { ...req.headers, host: BACKEND.host }
  delete headers['accept-encoding']
  const upstream = http.request(
    { host: BACKEND_HOST, port: BACKEND_PORT, method: req.method, path: req.url, headers, agent: proxyAgent },
    up => {
      if (req.url === '/healthz') up.headers['x-dsh-lan'] = HOST === '127.0.0.1' ? 'disabled' : 'enabled'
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
  if (isApiPath(new URL(req.url, 'http://app.local').pathname)) proxyHttp(req, res)
  else serveStatic(req, res)
})

server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url, 'http://app.local').pathname
  if (!pathname.startsWith('/ws/')) {
    socket.destroy()
    return
  }
  const upstream = net.connect(BACKEND_PORT, BACKEND_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    const raw = req.rawHeaders
    for (let i = 0; i < raw.length; i += 2) lines.push(`${raw[i]}: ${raw[i + 1]}`)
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
