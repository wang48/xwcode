/**
 * Noise IK end-to-end encryption layered on top of the Relay/WebRTC transport.
 *
 * Ported from the MIT VS Code client (`apps/vscode/src/remote.ts` SecureTransport)
 * and the Android client: the outer `AdaptiveTransport` only carries ciphertext;
 * this class performs the Noise IK handshake over the transport's secure
 * handshake channel and fragments application messages before encrypting them.
 */
import { NoiseIkSession, createNoisePrologue } from '@dsh-remote/crypto'
import { SecureMessageCodec, type TransportStats } from '@dsh-remote/protocol'
import type { RemoteTransport, SecureHandshakeTransport } from '@dsh-remote/webrtc'
import type { DeviceIdentity } from './identity.js'

/** Subset of the Host descriptor needed to pin and encrypt the channel. */
export interface SecureTransportHost {
  deviceId: string
  identityKey: string
}

const NOISE_HANDSHAKE_TIMEOUT_MS = 10_000

export class SecureTransport implements RemoteTransport {
  private noise?: NoiseIkSession
  private unsubscribe?: () => void
  private readonly incoming = new SecureMessageCodec()
  private readonly outgoing = new SecureMessageCodec()

  constructor(
    private readonly inner: SecureHandshakeTransport,
    private readonly identity: DeviceIdentity,
    private readonly host: SecureTransportHost,
  ) {}

  async connect(): Promise<void> {
    await this.inner.connect()
    const info = this.inner.connectionInfo()
    if (info.localDeviceId !== this.identity.deviceId || info.remoteDeviceId !== this.host.deviceId) {
      throw new Error('The remote connection was bound to an unexpected device.')
    }
    const noise = new NoiseIkSession({
      role: 'initiator',
      localPrivateKey: this.identity.privateKey,
      localPublicKey: this.identity.publicKey,
      remotePublicKey: this.host.identityKey,
      prologue: createNoisePrologue(info.connectionId, this.host.deviceId, this.identity.deviceId),
    })
    this.noise = noise
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('The encrypted handshake timed out.')), NOISE_HANDSHAKE_TIMEOUT_MS)
      const off = this.inner.onHandshake((step, data) => {
        try {
          if (step !== 2) throw new Error('The encrypted handshake arrived out of order.')
          noise.readHandshake(data)
          if (!noise.complete) throw new Error('The encrypted handshake did not complete.')
          finish()
        } catch (error) {
          finish(error instanceof Error ? error : new Error('The encrypted handshake failed.'))
        }
      })
      const finish = (error?: Error): void => {
        clearTimeout(timer)
        off()
        if (error === undefined) resolve()
        else reject(error)
      }
      void this.inner.sendHandshake(1, noise.writeHandshake()).catch(error => {
        finish(error instanceof Error ? error : new Error('The encrypted handshake failed.'))
      })
    })
    // Lets the AdaptiveTransport start its control lease (reconnect recovery).
    this.inner.markSecureReady?.()
  }

  async send(data: Uint8Array): Promise<void> {
    if (this.noise?.complete !== true) throw new Error('The encrypted channel is not connected.')
    const plaintextFrames = this.outgoing.encode(data)
    try {
      // Serialized by the caller (RemoteClientCore); each Noise message consumes
      // a nonce, so frames must stay in order.
      for (const plaintext of plaintextFrames) await this.inner.send(this.noise.encrypt(plaintext))
    } catch (error) {
      await this.close().catch(() => undefined)
      throw error
    }
  }

  onMessage(handler: (data: Uint8Array) => void): () => void {
    this.unsubscribe = this.inner.onMessage(data => {
      try {
        const decoded = this.noise?.complete === true ? this.incoming.decode(this.noise.decrypt(data)) : undefined
        if (decoded !== undefined) handler(decoded)
      } catch {
        // A decryption/reassembly failure is fatal for this channel.
        void this.close()
      }
    })
    return () => {
      this.unsubscribe?.()
      this.unsubscribe = undefined
    }
  }

  onClose(handler: (error?: Error) => void): () => void {
    return this.inner.onClose?.(handler) ?? (() => undefined)
  }

  getStats(): TransportStats {
    return this.inner.getStats()
  }

  async close(): Promise<void> {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.noise?.destroy()
    this.noise = undefined
    this.incoming.reset()
    this.outgoing.reset()
    await this.inner.close()
  }
}
