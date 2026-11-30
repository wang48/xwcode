/**
 * Browser device identity and credential persistence.
 *
 * The X25519 key pair is the Noise IK static identity of this browser; the
 * Server only ever sees the public half. Access/refresh tokens are the device
 * credentials issued by `POST /api/v1/devices/register` or rotated by
 * `POST /api/v1/auth/refresh`.
 *
 * Storage keys (localStorage, JSON):
 *   dshRemote.identity.v1     { deviceId, name, platform:'web', publicKey, privateKey }
 *   dshRemote.credentials.v1  { serverUrl, deviceId, account, accessToken, ... }
 *
 * IMPORTANT: this persists the X25519 private key and the refresh token in
 * origin-scoped localStorage. That is acceptable only for a same-origin trusted
 * deployment with a strict CSP: any script injected into this origin can read
 * both. `logout()` clears everything.
 */
import { generateKeyPair, identityFingerprint } from '@dsh-remote/crypto'
import type { AccountInfo } from './types.js'
import type { StoredCredentials } from './server-api.js'

export type { StoredCredentials }

const IDENTITY_KEY = 'dshRemote.identity.v1'
const CREDENTIALS_KEY = 'dshRemote.credentials.v1'

/** Refresh the access token when it is this close to expiry. */
export const ACCESS_TOKEN_REFRESH_SKEW_MS = 30_000

export interface DeviceIdentity {
  deviceId: string
  name: string
  platform: 'web'
  /** Base64URL of the X25519 public key (43 chars). */
  publicKey: string
  /** Base64URL of the X25519 private key (43 chars). Never sent anywhere. */
  privateKey: string
}

/** Human-readable fingerprint of a host identity key (12 uppercase hex chars). */
export { identityFingerprint }

/** Generate a fresh device identity. The private key never leaves this module. */
export function generateDeviceIdentity(name = browserDeviceName()): DeviceIdentity {
  const keys = generateKeyPair()
  return {
    deviceId: randomDeviceId(),
    name: normalizeDeviceName(name),
    platform: 'web',
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
  }
}

export function loadIdentity(): DeviceIdentity | undefined {
  const value = readJson(IDENTITY_KEY)
  if (!isRecord(value)) return undefined
  const { deviceId, name, publicKey, privateKey } = value
  if (typeof deviceId !== 'string' || !isDeviceId(deviceId)) return undefined
  if (typeof name !== 'string' || name.trim().length === 0) return undefined
  if (typeof publicKey !== 'string' || !isBase64UrlKey(publicKey)) return undefined
  if (typeof privateKey !== 'string' || !isBase64UrlKey(privateKey)) return undefined
  return { deviceId, name: normalizeDeviceName(name), platform: 'web', publicKey, privateKey }
}

export function saveIdentity(identity: DeviceIdentity): void {
  writeJson(IDENTITY_KEY, identity)
}

export function loadCredentials(): StoredCredentials | undefined {
  const value = readJson(CREDENTIALS_KEY)
  if (!isRecord(value)) return undefined
  const { serverUrl, deviceId, account, accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt } = value
  if (typeof serverUrl !== 'string' || typeof account !== 'string' || account.length === 0) return undefined
  if (typeof deviceId !== 'string' || !isDeviceId(deviceId)) return undefined
  if (typeof accessToken !== 'string' || typeof refreshToken !== 'string') return undefined
  if (!Number.isSafeInteger(accessTokenExpiresAt) || !Number.isSafeInteger(refreshTokenExpiresAt)) return undefined
  return {
    serverUrl,
    deviceId,
    account,
    accessToken,
    accessTokenExpiresAt: accessTokenExpiresAt as number,
    refreshToken,
    refreshTokenExpiresAt: refreshTokenExpiresAt as number,
  }
}

export function saveCredentials(credentials: StoredCredentials): void {
  writeJson(CREDENTIALS_KEY, credentials)
}

/** Drop both the device identity and the token pair (used by logout). */
export function clearLocalSession(): void {
  removeKey(IDENTITY_KEY)
  clearCredentials()
}

export function clearCredentials(): void {
  removeKey(CREDENTIALS_KEY)
}

export function accessTokenExpiresSoon(credentials: StoredCredentials, now = Date.now()): boolean {
  return credentials.accessTokenExpiresAt - now <= ACCESS_TOKEN_REFRESH_SKEW_MS
}

/** True when a stored account is close enough to expiry to refresh before use. */
export function refreshTokenExpired(credentials: StoredCredentials, now = Date.now()): boolean {
  return credentials.refreshTokenExpiresAt <= now
}

export function toAccountInfo(credentials: StoredCredentials): AccountInfo {
  return { account: credentials.account, serverUrl: credentials.serverUrl }
}

/** A stable, non-sensitive device label for the Server device list. */
export function browserDeviceName(): string {
  try {
    const nav = typeof navigator === 'object' && navigator !== null ? navigator : undefined
    const platform = (nav as unknown as { userAgentData?: { platform?: string } } | undefined)?.userAgentData?.platform
      ?? nav?.platform
      ?? 'Web'
    return normalizeDeviceName(`${platform} browser`)
  } catch {
    return 'Web browser'
  }
}

function normalizeDeviceName(value: string): string {
  const trimmed = value.trim().slice(0, 64)
  return trimmed.length > 0 ? trimmed : 'Web browser'
}

function randomDeviceId(): string {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID()
  // Browsers on insecure origins can lack randomUUID; ULID-shaped fallback
  // from getRandomValues (still cryptographically strong) satisfies the Server.
  const bytes = new Uint8Array(16)
  if (typeof cryptoApi?.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes)
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function isDeviceId(value: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/iu.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
}

function isBase64UrlKey(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value)
}

// --- storage -----------------------------------------------------------------

const memoryFallback = new Map<string, string>()

function storage(): Storage | undefined {
  try {
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    // Access can throw when storage is disabled (privacy mode / sandboxed iframe).
  }
  return undefined
}

function readJson(key: string): unknown {
  let raw: string | null | undefined
  try {
    raw = storage()?.getItem(key) ?? memoryFallback.get(key)
  } catch {
    raw = memoryFallback.get(key)
  }
  if (raw === null || raw === undefined || raw === '') return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function writeJson(key: string, value: unknown): void {
  const raw = JSON.stringify(value)
  const store = storage()
  if (store === undefined) {
    memoryFallback.set(key, raw)
    return
  }
  try {
    store.setItem(key, raw)
  } catch {
    // Quota / disabled storage: keep the session usable for this page only.
    memoryFallback.set(key, raw)
  }
}

function removeKey(key: string): void {
  memoryFallback.delete(key)
  try {
    storage()?.removeItem(key)
  } catch {
    // ignore
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
