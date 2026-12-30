import fs from 'node:fs'
import path from 'node:path'

// The desktop and standalone entry points serve the same privileged UI.
// Set defaults before routing so early errors also get the page policy.
export function setWebHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('content-security-policy', "frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
  res.setHeader('cache-control', 'no-store')
}

export function gatewayError(res) {
  if (res.headersSent) return res.destroy()
  res.writeHead(502, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { code: 'BAD_GATEWAY', message: '服务暂时不可用，请稍后重试。' } }))
}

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

function acceptsGzip(header = '') {
  for (const item of header.split(',')) {
    const [coding, parameter] = item.trim().toLowerCase().split(/\s*;\s*/)
    if (coding !== 'gzip') continue
    if (parameter === undefined) return true
    const quality = /^q\s*=\s*(\d*\.?\d+)$/.exec(parameter)
    return !!quality && Number(quality[1]) > 0 && Number(quality[1]) <= 1
  }
  return false
}

export function serveStatic(req, res, root, pathname, preview = false) {
  const candidate = path.resolve(root, '.' + pathname)
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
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
    hit = resolve(path.join(root, 'index.html'))
  }
  if (hit === undefined) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  if (preview && hit.file === path.join(root, 'index.html')) {
    fs.readFile(hit.file, 'utf8', (error, html) => {
      if (error) {
        res.writeHead(500).end()
        return
      }
      // Profiles may serve exactly the same build. Mark the uncached SPA entry
      // from this process while leaving the immutable assets shared.
      const body = html.replace(/<html\b/i, '<html data-xw-instance="preview"')
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
      res.end(req.method === 'HEAD' ? undefined : body)
    })
    return
  }
  const ext = path.extname(hit.file).toLowerCase()
  const immutable = /^\/assets\/.+-[\w-]{8,}\.[\w.]+$/.test(pathname)
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': hit.file.endsWith('index.html') ? 'no-store'
      : immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  }
  // Older builds and independently supplied desktop bundles can omit sidecars.
  if (immutable && (ext === '.js' || ext === '.css')) {
    headers.vary = 'Accept-Encoding'
    if (acceptsGzip(req.headers['accept-encoding'])) {
      const compressed = resolve(hit.file + '.gz')
      if (compressed) {
        hit = compressed
        headers['content-encoding'] = 'gzip'
      }
    }
  }
  res.writeHead(200, { ...headers, 'content-length': hit.size })
  if (req.method === 'HEAD') return res.end()
  fs.createReadStream(hit.file).on('error', () => res.destroy()).pipe(res)
}
