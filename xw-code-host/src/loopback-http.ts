import type { IncomingMessage, ServerResponse } from 'node:http'

/** Both local APIs listen on IPv4 loopback only. Keep browser-origin checks
 * separate from the management API's token and explicit action confirmation. */
export function loopbackRequestUrl(req: IncomingMessage, res: ServerResponse): URL | undefined {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('cross-origin-resource-policy', 'same-origin')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')

  const { localAddress, localPort } = req.socket
  const { host, origin } = req.headers
  if (localAddress !== '127.0.0.1' || !localPort || !host || req.headersDistinct.host?.length !== 1) return
  const authority = host.toLowerCase()
  const suffix = localPort === 80 && !authority.includes(':') ? '' : ':' + localPort
  if (authority !== '127.0.0.1' + suffix && authority !== 'localhost' + suffix) return
  const localOrigin = 'http://' + authority.replace(/:80$/, '')
  if (origin !== undefined && (req.headersDistinct.origin?.length !== 1 || origin !== localOrigin)) return
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return

  // Accept only origin-form request targets. Do not interpret a second
  // authority or use the incoming Host as the base before validating it.
  const path = req.url
  if (!path?.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return
  try {
    const url = new URL(path, localOrigin)
    if (url.origin === localOrigin) return url
  } catch { /* malformed local request */ }
}
