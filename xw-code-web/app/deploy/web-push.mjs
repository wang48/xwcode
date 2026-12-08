// Runs inside the authenticated, single-account Relay. Push providers receive
// an encrypted wake-up hint; conversation content stays on the Host.
import { createHash, ECDH, generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { buildPushPayload } from '@block65/webcrypto-web-push'
import { ApiError } from './store.js'

function invalid() { throw new ApiError('INVALID_MESSAGE', 400) }

function parseSubscription(value) {
  if (!value || typeof value.endpoint !== 'string' || value.endpoint.length > 2048) invalid()
  let url
  try { url = new URL(value.endpoint) } catch { invalid() }
  // Endpoints are supplied by enrolled browsers. Never issue HTTP requests to
  // arbitrary hosts or follow a push provider's redirects into the LAN.
  const provider = url.hostname === 'fcm.googleapis.com' ||
    url.hostname.endsWith('.push.apple.com') ||
    url.hostname === 'updates.push.services.mozilla.com' ||
    url.hostname.endsWith('.notify.windows.com')
  if (!provider || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || url.pathname === '/') invalid()
  const { auth, p256dh } = value.keys ?? {}
  if (typeof auth !== 'string' || !/^[\w-]{22}$/.test(auth) ||
      typeof p256dh !== 'string' || !/^[\w-]{87}$/.test(p256dh)) invalid()
  try {
    const point = Buffer.from(p256dh, 'base64url')
    if (point[0] !== 4) invalid()
    ECDH.convertKey(point, 'prime256v1')
  } catch { invalid() }
  const expirationTime = value.expirationTime ?? null
  if (expirationTime !== null && (!Number.isSafeInteger(expirationTime) || expirationTime <= Date.now())) invalid()
  return { endpoint: url.href, keys: { auth, p256dh }, expirationTime }
}

function newVapidKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y, d } = privateKey.export({ format: 'jwk' })
  return { privateKey: d, publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64url') }
}

function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value)
}

function digest(parts) { return createHash('sha256').update(JSON.stringify(parts)).digest('base64url') }

export class PushService {
  constructor(store, publicUrl, send = globalThis.fetch) {
    this.store = store
    this.send = send
    this.file = store.file + '.push.json'
    const binding = digest([store.account, store.state.salt, store.state.verifier])
    const saved = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : undefined
    this.state = saved?.binding === binding ? saved : { binding, subscriptions: {} }
    if (saved && saved.binding !== binding) this.save(this.state)
    const contact = publicUrl.protocol === 'https:' ? publicUrl.origin : `mailto:${store.account.includes('@') ? store.account : 'postmaster@localhost'}`
    this.subject = process.env.XW_PUSH_SUBJECT || contact
    this.delivered = new Map()
    this.inFlight = new Map()
  }

  save(next) {
    const temp = this.file + '.tmp'
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600 })
    renameSync(temp, this.file)
    this.state = next
  }

  key() {
    if (!this.state.vapid) this.save({ ...this.state, vapid: newVapidKeys() })
    return this.state.vapid.publicKey
  }

  active() {
    const now = Date.now()
    // A password/account change invalidates the binding on startup. Revoked
    // devices and installations whose device credential expired are excluded.
    const devices = new Set(Object.values(this.store.state.tokens)
      .filter(token => token.kind === 'refresh' && !token.used && token.expires > now)
      .map(token => token.deviceId))
    return Object.entries(this.state.subscriptions).filter(([id, sub]) =>
      devices.has(id) && this.store.state.devices[id]?.descriptor.role === 'client' &&
      !this.store.state.devices[id].revoked && (!sub.expirationTime || sub.expirationTime > now))
  }

  subscribe(deviceId, data) {
    const subscription = parseSubscription(data)
    this.key()
    const previous = this.state.subscriptions[deviceId]
    if (previous?.endpoint === subscription.endpoint && previous.expirationTime === subscription.expirationTime &&
        previous.keys.auth === subscription.keys.auth && previous.keys.p256dh === subscription.keys.p256dh) return
    const subscriptions = Object.fromEntries(this.active().filter(([, existing]) => existing.endpoint !== subscription.endpoint))
    subscriptions[deviceId] = subscription
    this.save({ ...this.state, subscriptions })
  }

  remove(deviceId) {
    if (!Object.hasOwn(this.state.subscriptions, deviceId)) return
    const subscriptions = { ...this.state.subscriptions }
    delete subscriptions[deviceId]
    this.save({ ...this.state, subscriptions })
  }

  async deliver(deviceId, subscription, event, key) {
    const payload = await buildPushPayload({ data: { ...event, deviceId }, options: { ttl: 900, urgency: 'high' } },
      subscription, { ...this.state.vapid, subject: this.subject })
    const host = this.store.state.devices[event.hostId]
    if (!host || host.revoked || !this.active().some(([id, sub]) => id === deviceId && sub === subscription)) return
    const response = await this.send(subscription.endpoint, { ...payload, redirect: 'manual', signal: AbortSignal.timeout(8000) })
    await response.body?.cancel()
    if ([404, 410].includes(response.status)) {
      if (this.state.subscriptions[deviceId] === subscription) this.remove(deviceId)
    } else if (!response.ok) {
      throw new ApiError('PUSH_DELIVERY_FAILED', 503)
    } else {
      this.delivered.set(key, Date.now() + 3600_000)
      if (this.delivered.size > 4096) this.delivered.delete(this.delivered.keys().next().value)
    }
  }

  async publish(hostId, data) {
    const { eventId, sessionId, backend, kind } = data ?? {}
    if (!['completed', 'approval'].includes(kind) || !['dsh', 'codex', 'claude'].includes(backend) || !validId(eventId) || !validId(sessionId)) invalid()
    const recipients = this.active()
    const event = { kind, backend, sessionId, hostId }
    const now = Date.now()
    for (const [key, expiration] of this.delivered) if (expiration < now) this.delivered.delete(key)
    // Limit concurrent outbound requests for a large installation. A partial
    // failure is retryable without duplicating accepted notifications.
    let failed = false
    for (let i = 0; i < recipients.length; i += 8) {
      const result = await Promise.allSettled(recipients.slice(i, i + 8).map(([id, subscription]) => {
        const key = digest([hostId, sessionId, backend, kind, eventId, id])
        if (this.delivered.has(key)) return
        const pending = this.inFlight.get(key)
        if (pending) return pending
        const delivery = this.deliver(id, subscription, event, key).finally(() => this.inFlight.delete(key))
        this.inFlight.set(key, delivery)
        return delivery
      }))
      if (result.some(item => item.status === 'rejected')) failed = true
    }
    if (failed) throw new ApiError('PUSH_DELIVERY_FAILED', 503)
  }
}

const services = new WeakMap()
export async function pushRoute(store, url, method, path, device, readBody) {
  const hostRoute = path === '/api/v1/push/events' || path === '/api/v1/push/status'
  if (device.role !== (hostRoute ? 'host' : 'client')) throw new ApiError('MEMBERSHIP_REQUIRED', 403)
  let service = services.get(store)
  if (!service) {
    service = new PushService(store, url)
    services.set(store, service)
  }
  const id = device.deviceId
  if (method === 'GET' && path === '/api/v1/push/key') {
    return { publicKey: service.key(), subscribed: service.active().some(([deviceId]) => deviceId === id) }
  }
  if (method === 'GET' && path === '/api/v1/push/status') return { enabled: service.active().length > 0 }
  if (method === 'PUT' && path === '/api/v1/push/subscription') service.subscribe(id, await readBody())
  else if (method === 'DELETE' && path === '/api/v1/push/subscription') service.remove(id)
  else if (method === 'POST' && path === '/api/v1/push/events') await service.publish(id, await readBody())
  else throw new ApiError('METHOD_NOT_FOUND', 404)
  return { status: 'ok' }
}
