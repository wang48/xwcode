// The workspace and native settings share Electron's default session. Check
// the current window and page on every call, including after navigation.
function installRendererPermissions(session, { scanner, workspace }) {
  function allowed(sender, permission, details, request, origin) {
    if (!sender || sender.isDestroyed() || details?.isMainFrame !== true) return false
    const frame = sender.mainFrame
    if (!frame || frame.detached || !details.requestingUrl ||
        frame.url.split('#')[0] !== details.requestingUrl.split('#')[0]) return false
    const page = URL.parse(frame.url)
    if (!page) return false
    for (const source of [origin, details.securityOrigin]) {
      if (source === undefined) continue
      // file: has an opaque web origin. The scanner predicate additionally
      // matches the exact application document and active settings section.
      if (page.protocol === 'file:') {
        if (source !== 'null' && URL.parse(source)?.protocol !== 'file:') return false
      } else if (URL.parse(source)?.origin !== page.origin) return false
    }
    const event = { sender, senderFrame: frame }
    if (permission === 'media') {
      if (page.protocol !== 'file:' || !scanner(event)) return false
      return request
        ? details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video'
        : details.mediaType === 'video'
    }
    if (!workspace(event)) return false
    if (permission === 'clipboard-sanitized-write') return true
    // Chromium has separate permission names for LAN and loopback in newer builds.
    return ['local-network-access', 'local-network', 'loopback-network'].includes(permission)
  }
  session.setPermissionCheckHandler((sender, permission, origin, details) =>
    allowed(sender, permission, details, false, origin))
  session.setPermissionRequestHandler((sender, permission, callback, details) =>
    callback(allowed(sender, permission, details, true)))
}

function externalWebAddress(target) {
  const url = URL.parse(target)
  if (!url?.hostname || url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return
  return url.href
}

module.exports = { installRendererPermissions, externalWebAddress }
