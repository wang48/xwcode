// Desktop bookmarks store only origins. Login sessions remain in the window's
// origin-scoped storage, and are never copied to the settings document.
function serverOrigin(value) {
  if (typeof value !== 'string') return null
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) return null
  return url.origin
}

function restoreWorkspace(saved = {}) {
  const origin = serverOrigin(saved.destination)
  const destination = origin || (['local', 'direct'].includes(saved.destination) ? saved.destination : 'home')
  // Editions before the endpoint list only stored the last destination.
  const bookmarks = Array.isArray(saved.endpoints) ? saved.endpoints : [origin]
  const endpoints = [...new Set(bookmarks.map(serverOrigin).filter(Boolean))]
  return { destination, endpoints, running: saved.running === true }
}

// HTTP is a deliberate opt-in for a trusted local network. A CGNAT
// address alone does not prove that Tailscale is protecting this link.
function sharingOrigin(value) {
  const origin = serverOrigin(value)
  if (!origin) return null
  const { protocol, hostname } = new URL(origin)
  if (protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return origin
  if (/^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(hostname)) return origin
  if (!/^\d+(?:\.\d+){3}$/.test(hostname)) return null
  const [a, b] = hostname.split('.').map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) ? origin : null
}

module.exports = { serverOrigin, restoreWorkspace, sharingOrigin }
