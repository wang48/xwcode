import { AdaptiveTransport, browserRtcFactory, stunOnlyIceServers } from '@dsh-remote/webrtc'
import type { RemoteConnectionOptions } from './connection.js'
import { ServerApi, ServerApiError } from './server-api.js'
import { FRAME_TRANSFER_CAPABILITIES } from './transfer-core.js'
import type { HostConnectionDetails } from './types.js'

/** Preserve a terminal reason through toReadableError and HostReconnect. */
export function authorizationFailure(error: unknown): Error | undefined {
  if (!(error instanceof Error)) return
  const code = 'code' in error ? error.code : undefined
  if (code === 'PEER_IDENTITY_MISMATCH' || code === 'INVALID_KEY' || code === 'SECURE_CHANNEL_FAILED') {
    return new Error('Host identity mismatch.')
  }
  if ((error instanceof ServerApiError && error.isUnauthorized) || (typeof code === 'string' && [
    'AUTH_REQUIRED', 'AUTH_INVALID', 'ACCOUNT_AUTH_REQUIRED', 'TOKEN_EXPIRED', 'TOKEN_REUSED',
    'DEVICE_NOT_FOUND', 'DEVICE_REVOKED', 'DEVICE_OWNERSHIP_REQUIRED', 'MEMBERSHIP_REQUIRED',
  ].includes(code))) return new Error('Unauthorized. Sign in again.')
  if (error instanceof ServerApiError && error.status === 403) return new Error('The Server refused this request (403).')
}

/**
 * Negotiate before installing Noise, RPC subscriptions or any UI callbacks.
 * Self-hosted Relay requires 'relay' in every offer. AdaptiveTransport falls
 * back to it internally, so only intercept a direct failure when a TURN-only
 * attempt is actually available. Every new offer needs its own connectionId.
 */
export async function connectHostTransport(options: RemoteConnectionOptions, signal: AbortSignal): Promise<AdaptiveTransport> {
  const { serverUrl, identity, accessToken, host, clientGroup, refreshAccessToken } = options
  const url = new URL('/ws/v1/connect', serverUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const forceRelay = options.forceRelay || host.webRtcEnabled === false || typeof RTCPeerConnection !== 'function'
  const rtc = forceRelay ? undefined : browserRtcFactory()
  const api = new ServerApi(serverUrl, accessToken)
  const capabilities = [
    ...(rtc ? ['transport.lan', 'transport.p2p', 'transport.turn'] : []),
    'transport.relay', 'transport.relay.attach', 'harness.api.v1', ...FRAME_TRANSFER_CAPABILITIES,
    ...(clientGroup ? [`xw.multi-host.v1.${clientGroup}`] : []),
  ]

  async function attempt(turnOnly: boolean): Promise<AdaptiveTransport> {
    signal.throwIfAborted()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    let hasTurn = false
    let tryTurn = false
    let denied: Error | undefined
    const transport = new AdaptiveTransport(url.toString(), {
      role: 'client', deviceId: identity.deviceId, targetDeviceId: host.deviceId,
      accessToken, refreshAccessToken, capabilities, forceRelay, signal: controller.signal,
      preferredTransports: forceRelay ? ['relay'] : turnOnly ? ['turn', 'relay'] : ['lan', 'p2p', 'relay'],
      // Even without STUN, a short host-candidate attempt can connect on a LAN.
      iceServersTimeoutMs: 1_500,
      negotiateTimeoutMs: turnOnly ? 4_500 : 2_500,
      rtcFactory: rtc && {
        create(config) {
          // Timed out or removed between offers: do not wait for an impossible pair.
          if (turnOnly && !config.iceServers?.length) throw new Error('TURN unavailable')
          return rtc.create(config)
        },
      },
      async fetchIceServers(connectionId, requestSignal) {
        try {
          const servers = await api.turnCredentials(connectionId, requestSignal)
          requestSignal?.throwIfAborted()
          const turn = servers.filter(server => server.credential !== undefined)
          if (turnOnly) return turn
          hasTurn = turn.length > 0 && (await transport.connectionDetails()).negotiatedCapabilities.includes('transport.turn')
          return stunOnlyIceServers(servers)
        } catch (error) {
          // AdaptiveTransport treats fetch failures as empty ICE. Revocation or
          // authorization failure must instead stop this link before signaling.
          denied = authorizationFailure(error)
          if (denied) controller.abort()
          throw error
        }
      },
      onWebRtcFallback() {
        if (!turnOnly && hasTurn) {
          tryTurn = true
          controller.abort()
        }
      },
    })
    try {
      await transport.connect()
      signal.throwIfAborted()
      return transport
    } catch (error) {
      await transport.close()
      if (denied) throw denied
      if (!tryTurn) throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
    return attempt(true)
  }
  return attempt(false)
}

/** A control WebSocket exists even for direct links. Use only the selected
 * data plane; without browser candidate-pair evidence, don't claim LAN/P2P. */
export async function hostConnectionDetails(transport: AdaptiveTransport, hostDeviceId: string): Promise<HostConnectionDetails | undefined> {
  const details = await transport.connectionDetails()
  const stats = transport.getStats()
  if (!stats.connected || stats.mode === 'Disconnected') return
  const rtc = details.webRtc
  let mode: HostConnectionDetails['mode'] = 'WebRTC'
  if (stats.mode === 'Relay') mode = 'Relay'
  else if (rtc?.transport === 'turn') mode = 'TURN'
  else if (rtc?.transport && rtc.mode && rtc.localCandidateType && rtc.remoteCandidateType) mode = rtc.mode
  const rttMs = rtc?.currentRoundTripTimeMs ?? stats.rttMs
  return {
    hostDeviceId, mode, bytesSent: stats.bytesSent ?? 0, bytesReceived: stats.bytesReceived ?? 0,
    ...(rttMs !== undefined && Number.isFinite(rttMs) && rttMs >= 0 ? { rttMs: Math.round(rttMs) } : {}),
  }
}
