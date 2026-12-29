import type { RemoteTransport } from '@dsh-remote/webrtc'
import type { RemoteHostInfo } from './types.js'

// Local cache keys only. No server login, membership or key material exists
// on this transport. The Electron main process owns the child and the frame.
export const desktopScope = { serverUrl: 'xw-local://desktop', account: '本机' }
export const desktopDevice = 'local-desktop'

export async function desktopDirectory(local: DesktopLocalHost): Promise<RemoteHostInfo[]> {
  const info = await local.describe()
  return [{ ...info, deviceId: desktopDevice, identityKey: '', membershipId: '' }]
}

export class DesktopTransport implements RemoteTransport {
  private id?: string
  private closed = false
  private unsubscribe?: () => void
  private readonly messages = new Set<(data: Uint8Array) => void>()
  private readonly disconnects = new Set<(error?: Error) => void>()
  constructor(private readonly bridge: DesktopLocalHost) {}

  async connect() {
    if (this.closed) throw new Error('本机连接已取消。')
    const id = await this.bridge.open()
    if (this.closed) {
      this.bridge.close(id)
      throw new Error('本机连接已取消。')
    }
    this.id = id
    this.unsubscribe = this.bridge.subscribe((source, data) => {
      if (this.id !== source) return
      if (data) {
        for (const notify of this.messages) notify(data)
      } else this.lost()
    })
  }

  async send(data: Uint8Array) {
    if (!this.id) throw new Error('未连接到本机会话服务。')
    try { await this.bridge.send(this.id, data) }
    catch (error) { this.lost(); throw error }
  }

  private lost() {
    if (this.closed) return
    void this.close()
    for (const notify of this.disconnects) notify(new Error('本机会话服务已断开，请稍后重试。'))
  }

  onMessage(notify: (data: Uint8Array) => void) {
    this.messages.add(notify)
    return () => this.messages.delete(notify)
  }

  onClose(notify: (error?: Error) => void) {
    this.disconnects.add(notify)
    return () => this.disconnects.delete(notify)
  }

  async close() {
    this.closed = true
    this.unsubscribe?.()
    if (this.id) this.bridge.close(this.id)
    this.id = undefined
  }

  getStats() {
    return { mode: 'IPC' as const, connected: Boolean(this.id) }
  }
}
