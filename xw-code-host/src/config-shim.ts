/**
 * Minimal shim for the vendored plugin's `config.js`, which imports
 * `@deepseek-ai/schemastery` at module load. The standalone Host only needs the
 * server URL normalization helper, so the schema definitions are not bundled.
 * URL validation comes from the MIT ds-harness-remote source (config.ts).
 * XW Code defaults to the local self-hosted Web/Relay origin.
 */
export const DEFAULT_REMOTE_SERVER_URL = 'http://localhost:8080'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

function isPrivateIpv6(hostname: string): boolean {
  const host = (hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname).toLowerCase()
  if (!host.includes(':') || !/^[0-9a-f:]+$/.test(host)) return false
  if (host === '::1') return true
  return /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)
}

function isPrivateNetworkHostname(hostname: string): boolean {
  if (LOCAL_HOSTS.has(hostname)) return true
  if (isPrivateIpv6(hostname)) return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname)
  if (match === null) return false
  const octets = match.slice(1).map(Number)
  if (octets.some(value => value > 255)) return false
  const [a, b] = octets
  return a === 10
    || (a === 172 && b! >= 16 && b! <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)
    || (a === 100 && b! >= 64 && b! <= 127)
}

export function normalizeServerUrl(value: string): string {
  const url = new URL(value)
  const privateHttp = url.protocol === 'http:' && isPrivateNetworkHostname(url.hostname)
  if (url.protocol !== 'https:' && !privateHttp) {
    throw new TypeError('serverUrl must use HTTPS (HTTP is allowed only for localhost or private-network addresses)')
  }
  if (url.username !== '' || url.password !== '') {
    throw new TypeError('serverUrl must not contain credentials')
  }
  if (url.search !== '' || url.hash !== '') {
    throw new TypeError('serverUrl must not contain query parameters or fragments')
  }
  if (url.pathname !== '' && url.pathname !== '/') {
    throw new TypeError('serverUrl must be an origin without a path')
  }
  return url.origin
}
