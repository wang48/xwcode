/**
 * Minimal browser REST client for a self-hosted ds-harness-remote Server.
 *
 * Ported from the MIT VS Code client (`apps/vscode/src/server-api.ts`).
 * Only the endpoints needed by this app are kept:
 *
 *   POST   /api/v1/auth/login          account login (email + password)
 *   POST   /api/v1/devices/register    register this browser as a client device
 *   POST   /api/v1/auth/refresh        rotate the device token pair
 *   GET    /api/v1/devices             device list (hosts + clients, no identityKey)
 *   GET    /api/v1/devices/:id         full host descriptor (identityKey, membershipId)
 *   GET    /api/v1/devices/:id/presence authoritative online state
 *   DELETE /api/v1/devices/self        revoke this browser device
 *   GET    /api/v1/turn/credentials    ICE servers for an authorized link
 */
import { deviceTokenPairSchema, type DeviceTokenPair } from '@dsh-remote/protocol'
import type { RtcIceServer } from '@dsh-remote/webrtc'
import type { HostDirectoryEntry, RemoteHostInfo } from './types.js'

/** Reported as `clientVersion` on device registration; the Server only records it. */
export const CLIENT_VERSION = '0.5.21-web'

const REQUEST_TIMEOUT_MS = 10_000

export interface AccountLogin {
  token: string
  account: string
}

export interface ClientDeviceRegistration {
  deviceId: string
  name: string
  platform: 'web'
  identityKey: string
}

export interface StoredCredentials extends DeviceTokenPair {
  serverUrl: string
  deviceId: string
  account: string
}

/** Error raised for every non-2xx REST response. */
export class ServerApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message)
    this.name = 'ServerApiError'
  }

  /** True when the Server rejected the bearer token itself (not a business error). */
  get isUnauthorized(): boolean {
    // The self-hosted Relay also uses AUTH_INVALID with HTTP 403 for a
    // disallowed browser origin. Re-entering a password cannot fix that.
    return this.status === 401 || (this.status === 403 && this.code === 'DEVICE_REVOKED')
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function requiresServerPage(url: URL): boolean {
  const current = typeof location === 'object' && location !== null ? location.origin : undefined
  return url.protocol === 'http:' && !LOOPBACK.has(url.hostname) && url.origin !== current
}

// Check the URL parser's canonical literal, not a DNS suffix. The shared
// 100.64/10 range can be used by a tailnet but does not prove VPN membership.
export function privateAddress(hostname: string): boolean {
  if (/^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(hostname)) return true
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false
  const [a, b] = hostname.split('.').map(Number)
  return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168
    || a === 169 && b === 254 || a === 100 && b >= 64 && b <= 127
}

/** Plain HTTP is limited to loopback and same-origin private network literals. */
export function normalizeServerUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('请填写完整的 HTTP 或 HTTPS 服务器地址。')
  }
  if (url.username || url.password) throw new Error('服务器地址不能包含用户名或密码。')
  if (url.protocol === 'https:') return url.origin
  if (url.protocol === 'http:') {
    if (!LOOPBACK.has(url.hostname) && !privateAddress(url.hostname)) {
      throw new Error('公网服务器请使用 HTTPS 地址。仅可信内网 IP 和本机地址可使用 HTTP。')
    }
    if (!requiresServerPage(url)) return url.origin
    throw new Error('请直接打开这台服务器的网页，或使用它的 HTTPS 地址。')
  }
  throw new Error('请使用 HTTP 或 HTTPS 服务器地址。')
}

/** Browser origin when the app is served same-origin as the Server. */
export function defaultServerUrl(): string {
  if (typeof location === 'object' && location !== null && /^https?:$/.test(location.protocol)) return location.origin
  return 'http://localhost:8080'
}

export class ServerApi {
  readonly baseUrl: string

  constructor(url: string, private readonly token?: string) {
    this.baseUrl = normalizeServerUrl(url)
  }

  async login(email: string, password: string): Promise<AccountLogin> {
    const body = record(await this.request('/api/v1/auth/login', { method: 'POST', body: JSON.stringify({ email: email.trim(), password }) }, false), 'account login')
    if (typeof body.token !== 'string' || typeof body.account !== 'string') throw new Error('The Server returned an invalid account login response.')
    return { token: body.token, account: body.account }
  }

  /**
   * Register this browser as a client device. The account token returned by
   * `login()` authorizes the registration; the response is the device token
   * pair used for every subsequent request.
   */
  async registerClient(device: ClientDeviceRegistration, accountToken: string): Promise<DeviceTokenPair> {
    const body = await this.request('/api/v1/devices/register', {
      method: 'POST',
      body: JSON.stringify({
        v: 1,
        device: {
          deviceId: device.deviceId,
          name: device.name,
          role: 'client',
          platform: device.platform,
          identityKey: device.identityKey,
          clientVersion: CLIENT_VERSION,
        },
      }),
    }, false, accountToken)
    return tokenPair(body)
  }

  async refresh(deviceId: string, refreshToken: string): Promise<DeviceTokenPair> {
    const body = await this.request('/api/v1/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ deviceId, refreshToken }),
    }, false)
    return tokenPair(body)
  }

  /** Register the opposite-role device with an existing device token (unused). */
  async registerOwnedRole(device: ClientDeviceRegistration): Promise<DeviceTokenPair> {
    const body = await this.request('/api/v1/devices/register', {
      method: 'POST',
      body: JSON.stringify({
        v: 1,
        device: {
          deviceId: device.deviceId,
          name: device.name,
          role: 'client',
          platform: device.platform,
          identityKey: device.identityKey,
          clientVersion: CLIENT_VERSION,
        },
      }),
    })
    return tokenPair(body)
  }

  /** Revoke this browser device; the persisted token pair becomes useless. */
  async removeSelf(): Promise<void> {
    await this.request('/api/v1/devices/self', { method: 'DELETE' })
  }

  async pushSettings() {
    const data = await this.request('/api/v1/push/key').catch(error => {
      if (error instanceof ServerApiError && error.status === 404) throw new Error('请升级这台服务器以启用任务通知。')
      throw error
    })
    const value = record(data, 'push settings')
    if (typeof value.publicKey !== 'string' || typeof value.subscribed !== 'boolean') throw new Error('服务器未提供通知配置。')
    return { publicKey: value.publicKey, subscribed: value.subscribed }
  }

  async setPushSubscription(subscription: PushSubscriptionJSON | null): Promise<void> {
    await this.request('/api/v1/push/subscription', subscription
      ? { method: 'PUT', body: JSON.stringify(subscription) }
      : { method: 'DELETE' })
  }

  /** Issued for one accepted connection, never cached or reused on a new link. */
  async turnCredentials(connectionId: string, signal?: AbortSignal): Promise<RtcIceServer[]> {
    const value = await this.request(`/api/v1/turn/credentials?connection_id=${encodeURIComponent(connectionId)}`,
      { cache: 'no-store', signal })
    if (!isRecord(value) || !Array.isArray(value.iceServers)) return []
    const servers: RtcIceServer[] = []
    for (const row of value.iceServers) {
      if (!isRecord(row)) continue
      const urls = Array.isArray(row.urls) ? row.urls : [row.urls]
      const stun = urls.filter((url): url is string => typeof url === 'string' && /^stuns?:[^\s@]+$/i.test(url))
      if (stun.length) servers.push({ urls: stun })
      const turn = urls.filter((url): url is string => typeof url === 'string' && /^turns?:[^\s@]+$/i.test(url))
      if (turn.length && typeof row.username === 'string' && row.username && typeof row.credential === 'string' && row.credential) {
        servers.push({ urls: turn, username: row.username, credential: row.credential })
      }
    }
    return servers
  }

  multiHost = false

  private async directoryRows() {
    const value = record(await this.request('/api/v1/devices'), 'device list')
    this.multiHost = value.multiHost === true
    if (!Array.isArray(value.items)) throw new Error('The Server returned an invalid device list.')
    return value.items.filter((item): item is Record<string, unknown> & {deviceId: string} =>
      isRecord(item) && item.role === 'host' && typeof item.deviceId === 'string')
  }

  // Presence comes from the directory snapshot. Only channels held by this
  // workspace need a descriptor to verify that the device hasn't re-paired.
  async hostSummaries(channelIds: readonly string[] = []): Promise<(HostDirectoryEntry | RemoteHostInfo)[]> {
    const verify = new Set(channelIds)
    return Promise.all((await this.directoryRows()).map(async row => ({
      ...(verify.has(row.deviceId) && await this.channelIdentity(row.deviceId)),
      deviceId: row.deviceId,
      name: typeof row.name === 'string' ? row.name : row.deviceId,
      platform: typeof row.platform === 'string' ? row.platform : 'unknown',
      online: typeof row.online === 'boolean' ? row.online : (await this.presence(row.deviceId)).online,
      lastSeenAt: typeof row.lastSeenAt === 'number' ? row.lastSeenAt : undefined,
      clientVersion: typeof row.clientVersion === 'string' ? row.clientVersion : undefined,
      harnessVersion: typeof row.harnessVersion === 'string' ? row.harnessVersion : undefined,
    })))
  }

  private async channelIdentity(deviceId: string) {
    try {
      const descriptor = record(await this.request(`/api/v1/devices/${encodeURIComponent(deviceId)}`), 'host descriptor')
      const { membershipId, identityKey } = descriptor
      if (descriptor.deviceId !== undefined && descriptor.deviceId !== deviceId) return
      if (typeof membershipId === 'string' && membershipId && typeof identityKey === 'string' && identityKey) {
        return { membershipId, identityKey }
      }
    } catch (error) {
      // A stale or unavailable descriptor does not invalidate the list or
      // prove that a session is connected. Still propagate login failures.
      if (error instanceof ServerApiError && error.isUnauthorized) throw error
    }
  }

  /**
   * Online Hosts with their pinned identity key. The device list endpoint
   * strips `identityKey`, so each host descriptor is fetched separately, then
   * presence is read from its authoritative endpoint. A failed presence read
   * is a directory error and must not label an otherwise reachable host offline.
   */
  async hosts(): Promise<RemoteHostInfo[]> {
    const hosts: RemoteHostInfo[] = []
    for (const item of await this.directoryRows()) {
      let descriptor, presence
      try {
        descriptor = record(await this.request(`/api/v1/devices/${encodeURIComponent(item.deviceId)}`), 'host descriptor')
        if (typeof descriptor.identityKey !== 'string' || typeof descriptor.membershipId !== 'string') continue
        presence = await this.presence(item.deviceId)
      } catch (error) {
        // Another client may remove this host between the list and detail reads.
        if (error instanceof ServerApiError && error.status === 404 && error.code === 'DEVICE_NOT_FOUND') continue
        throw error
      }
      hosts.push({
        deviceId: item.deviceId,
        name: typeof descriptor.name === 'string' ? descriptor.name : typeof item.name === 'string' ? item.name : item.deviceId,
        platform: typeof descriptor.platform === 'string' ? descriptor.platform : 'unknown',
        identityKey: descriptor.identityKey,
        membershipId: descriptor.membershipId,
        ...(typeof item.webRtcEnabled === 'boolean' ? { webRtcEnabled: item.webRtcEnabled } : {}),
        // Presence is authoritative; descriptor snapshots can keep a stale
        // online flag after the Host disconnects.
        online: presence.online,
        ...(typeof presence.lastSeenAt === 'number'
          ? { lastSeenAt: presence.lastSeenAt }
          : typeof descriptor.lastSeenAt === 'number'
            ? { lastSeenAt: descriptor.lastSeenAt }
            : {}),
        ...(typeof descriptor.clientVersion === 'string' ? { clientVersion: descriptor.clientVersion } : {}),
        ...(typeof descriptor.harnessVersion === 'string' ? { harnessVersion: descriptor.harnessVersion } : {}),
      })
    }
    return hosts
  }

  async presence(deviceId: string): Promise<{ online: boolean; lastSeenAt?: number }> {
    const body = record(await this.request(`/api/v1/devices/${encodeURIComponent(deviceId)}/presence`), 'device presence')
    if (body.deviceId !== deviceId
      || typeof body.online !== 'boolean'
      || (body.lastSeenAt !== null && body.lastSeenAt !== undefined && !Number.isSafeInteger(body.lastSeenAt))) {
      throw new Error('The Server returned an invalid device presence.')
    }
    return {
      online: body.online,
      ...(typeof body.lastSeenAt === 'number' ? { lastSeenAt: body.lastSeenAt } : {}),
    }
  }

  private async request(path: string, init: RequestInit = {}, authenticated = true, overrideToken?: string): Promise<unknown> {
    const token = overrideToken ?? this.token
    if (authenticated && token === undefined) throw new ServerApiError(401, 'AUTH_REQUIRED', 'Sign in first.')
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        redirect: 'error',
        signal: init.signal ?? timeoutSignal(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error(error instanceof Error && error.name === 'TimeoutError'
        ? '服务器响应超时，请稍后重试。'
        : '无法连接服务器，请检查服务地址和网络连接。')
    }
    const text = await response.text()
    let body: unknown
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        body = undefined
      }
    }
    if (!response.ok) {
      const error = isRecord(body) && isRecord(body.error) ? body.error : undefined
      const code = typeof error?.code === 'string' ? error.code : undefined
      const message = typeof error?.message === 'string'
        ? error.message
        : typeof (isRecord(body) ? body.message : undefined) === 'string'
          ? (body as Record<string, unknown>).message as string
          : `Server request failed (${response.status}).`
      throw new ServerApiError(response.status, code, message)
    }
    return body
  }
}

function tokenPair(input: unknown): DeviceTokenPair {
  const parsed = deviceTokenPairSchema.safeParse(input)
  if (!parsed.success) throw new Error('The Server returned invalid device credentials.')
  return parsed.data
}

function timeoutSignal(milliseconds: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(milliseconds)
  const controller = new AbortController()
  setTimeout(() => controller.abort(new Error('Server request timed out.')), milliseconds)
  return controller.signal
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`The Server returned an invalid ${label}.`)
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
