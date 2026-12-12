// Static file server and same-origin proxy for the XW Code Web client.
//
// Serves the built SPA and proxies the Server REST/WebSocket endpoints so the
// browser origin stays same-origin with the Server's DSH_SERVER_PUBLIC_URL.
//
// Env:
//   HOST          bind address (default 0.0.0.0)
//   PORT          listen port (default 8080)
//   BACKEND       ds-harness-remote Server origin (default http://127.0.0.1:18080)
//   STATIC_ROOT   built SPA directory (default ./dist)
import http from 'node:http'
import net from 'node:net'
import { serveStatic } from './static.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST = process.env.HOST ?? '0.0.0.0'
const PORT = Number(process.env.PORT ?? 8080)
const BACKEND = new URL(process.env.BACKEND ?? 'http://127.0.0.1:18080')
const STATIC_ROOT = path.resolve(process.env.STATIC_ROOT ?? path.join(HERE, '..', 'dist'))
const BACKEND_HOST = BACKEND.hostname
const BACKEND_PORT = Number(BACKEND.port || 80)

const proxyAgent = new http.Agent({ keepAlive: true, maxSockets: 64 })

const isApiPath = pathname =>
  pathname.startsWith('/api/') || pathname === '/healthz' || pathname === '/health'

function proxyHttp(req, res) {
  const headers = { ...req.headers, host: BACKEND.host }
  delete headers['accept-encoding']
  const upstream = http.request(
    { host: BACKEND_HOST, port: BACKEND_PORT, method: req.method, path: req.url, headers, agent: proxyAgent },
    up => {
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

const server = http.createServer((req, res) => {
  let pathname
  try { pathname = decodeURIComponent(new URL(req.url, 'http://app.local').pathname) }
  catch { res.writeHead(400).end(); return }
  if (isApiPath(pathname)) proxyHttp(req, res)
  else serveStatic(req, res, STATIC_ROOT, pathname)
})

server.on('upgrade', (req, socket, head) => {
  let pathname
  try { pathname = new URL(req.url, 'http://app.local').pathname }
  catch { socket.destroy(); return }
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

server.on('error', error => {
  const detail = error.code === 'EADDRINUSE'
    ? '端口已被占用，请关闭占用的程序或修改 PORT 后重试。'
    : error.message
  console.error(`XW Code Web 无法监听 ${HOST}:${PORT}。${detail}`)
  process.exitCode = 1
})

server.listen(PORT, HOST, () => {
  console.log(`XW Code Web listening on http://${HOST}:${server.address().port}`)
  console.log(`  static: ${STATIC_ROOT}`)
  console.log(`  backend: ${BACKEND.href}`)
})
