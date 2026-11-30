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
  const destination = origin || (saved.destination === 'local' ? 'local' : 'home')
  // Editions before the endpoint list only stored the last destination.
  const bookmarks = Array.isArray(saved.endpoints) ? saved.endpoints : [origin]
  const endpoints = [...new Set(bookmarks.map(serverOrigin).filter(Boolean))]
  return { destination, endpoints, running: saved.running === true }
}

module.exports = { serverOrigin, restoreWorkspace }
