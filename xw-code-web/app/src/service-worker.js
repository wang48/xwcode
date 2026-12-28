// Vite supplies the exact public files for this build. API responses, messages,
// uploads and URLs carrying credentials never enter Cache Storage.
const shell = new Set(__XW_SHELL_FILES__)
const prefix = 'xw-code-pwa-shell-'
const cacheName = prefix + '__XW_SHELL_REVISION__'

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    // The page has normally just downloaded the hashed JS and CSS. Reuse
    // fresh HTTP cache entries while still refreshing unversioned shell files.
    await cache.addAll([...shell].map(path => new Request(path, {
      cache: path.startsWith('/assets/') ? 'default' : 'reload', credentials: 'omit',
    })))
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

async function cachedShellFile(request) {
  // Storage can become unavailable after installation. Keep online loads usable.
  try { return await caches.match(request, { cacheName }) } catch { return undefined }
}

async function shellNavigation(request, hasQuery) {
  const cached = await cachedShellFile('/index.html')
  if (!cached) return fetch(request)
  // A query may carry pairing or login parameters. Keep its normal navigation
  // lifetime and never put its response in the offline cache.
  if (hasQuery) return fetch(request).catch(() => cached)

  // A LAN address can remain reachable while the server stops responding.
  // Bound the wait for response headers when an installed shell can take over.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2500)
  try {
    const response = await fetch(request, { signal: controller.signal })
    // During a rolling restart, a reverse proxy may answer before the Web
    // server is back. Preserve access challenges and non-transient errors.
    if ([502, 503, 504].includes(response.status)) return cached
    return response
  } catch {
    return cached
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('authorization')) return

  // Fetch current HTML online. A clean, previously installed shell can be
  // opened offline. Never write the response to a private navigation to cache.
  if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
    event.respondWith(shellNavigation(request, !!url.search))
  } else if (!url.search && shell.has(url.pathname)) {
    event.respondWith(cachedShellFile(request).then(cached => cached ?? fetch(request)))
  }
})

function isIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value)
}

function conversationTarget(value) {
  if (!value || ![value.hostId, value.sessionId, value.deviceId].every(isIdentifier)) return null
  const { hostId, sessionId, deviceId } = value
  return { hostId, sessionId, deviceId }
}

self.addEventListener('push', event => {
  let payload
  try {
    payload = event.data?.json()
  } catch {
    return
  }
  const target = conversationTarget(payload)
  if (!target || (payload.kind !== 'approval' && payload.kind !== 'completed')) return
  const tag = JSON.stringify([target.deviceId, target.hostId, target.sessionId, payload.kind])
  event.waitUntil(self.registration.showNotification('XW Code', {
    body: payload.kind === 'approval' ? '会话正在等待你的批准' : '本轮任务已完成',
    icon: '/pwa-192.png',
    tag,
    data: target,
  }))
})

function deliverToWindow(client, target) {
  // A restored window can be alive before React has mounted its listener.
  // Keep the notification's user activation available for openWindow in that case.
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const timeout = setTimeout(() => finish(false), 750)
    function finish(accepted) {
      clearTimeout(timeout)
      channel.port1.close()
      resolve(accepted)
    }
    channel.port1.onmessage = event => finish(event.data?.type === 'xw-conversation-received')
    try {
      client.postMessage({ type: 'xw-open-conversation', ...target }, [channel.port2])
    } catch {
      channel.port2.close()
      finish(false)
    }
  })
}

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = conversationTarget(event.notification.data)
  if (!target) return
  const query = new URLSearchParams({ host: target.hostId, session: target.sessionId, device: target.deviceId })
  const url = new URL('/#conversation?' + query, self.location.origin)
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' })
    const appWindows = windows.filter(client => {
      const page = new URL(client.url)
      return page.origin === url.origin && (page.pathname === '/' || page.pathname === '/index.html') && !page.searchParams.has('mock')
    })
    const client = appWindows.find(client => client.focused) ?? appWindows.find(client => client.visibilityState === 'visible') ?? appWindows[0]
    if (client && await deliverToWindow(client, target)) {
      try {
        await client.focus()
        return
      } catch { /* The OS may have discarded the window. Open the saved route. */ }
    }
    try {
      if (await self.clients.openWindow(url.href) || !client) return
    } catch (error) {
      if (!client) throw error
    }
    // Browsers that deny opening a new window can still navigate a controlled
    // client. Prefer a fresh window above to preserve an existing editor draft.
    await client.navigate(url.href)
  })())
})
