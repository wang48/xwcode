import type { ConnectionState, RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { connectionIssue, HostReconnect } from './host-reconnect.js'

export function sameHost(a: RemoteHostInfo, b: RemoteHostInfo) {
  return a.deviceId === b.deviceId && a.membershipId === b.membershipId && a.identityKey === b.identityKey
}

export interface HostChannel {
  host: RemoteHostInfo
  client: RemoteClient
  state: ConnectionState
  error?: string
  lastHostError?: string
}

interface Entry extends HostChannel {
  recovery: HostReconnect
  unsubscribe: () => void
}

/** A selection changes which channel the Shell sees. It never retargets an
 * existing channel's RPCs or transfers its event subscriptions to another Host. */
export class HostConnections {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<() => void>()
  private channels: HostChannel[] = []
  private closingRoot?: Promise<void>
  private directoryGeneration = 0

  constructor(
    private readonly root: RemoteClient,
    private readonly listHosts: () => Promise<RemoteHostInfo[]>,
    private readonly onDirectory: (hosts: RemoteHostInfo[]) => void,
    private readonly direct = false,
  ) {}

  snapshot = () => this.channels
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish() {
    this.channels = Array.from(this.entries.values(), ({ host, client, state, error, lastHostError }) =>
      ({ host, client, state, error, lastHostError }))
    this.listeners.forEach(listener => listener())
  }

  has(host: RemoteHostInfo) {
    const entry = this.entries.get(host.deviceId)
    return !!entry && sameHost(entry.host, host)
  }

  // Removing one computer invalidates directory reads by every channel,
  // including retries for other computers that can still finish normally.
  invalidateDirectory() {
    this.directoryGeneration++
  }

  private add(host: RemoteHostInfo) {
    const id = host.deviceId
    const client = this.entries.size ? this.root.createHostClient?.() : this.root
    // An older Relay permits exactly one connection per browser. Retire the
    // old watcher before reusing that channel, including queued retries.
    if (!client) void this.clear()
    const channel = client ?? this.root
    const update = (state: ConnectionState, error?: string, stage: 'host' | 'directory' = 'host') => {
      if (this.entries.get(id) !== entry) return
      entry.state = state
      // A retry (or a close without a reason) isn't recovery. A directory
      // failure can explain why we didn't retry the last failed Host handshake.
      if (state === 'connected') {
        entry.error = entry.lastHostError = undefined
      } else if (error) {
        entry.error = error
        if (stage === 'host') entry.lastHostError = error
      }
      this.publish()
    }
    let directoryRead: number
    let interrupted: Error | undefined
    const recovery = new HostReconnect({
      listHosts: () => {
        directoryRead = this.directoryGeneration
        return this.listHosts()
      },
      connect: async target => {
        if (!sameHost(host, target)) throw new Error('Host identity changed')
        if (channel === this.root && this.closingRoot) await this.closingRoot
        if (this.entries.get(id) !== entry) return
        await channel.connect(target)
      },
    }, {
      attempting: () => { interrupted = undefined; update('connecting') },
      hosts: list => {
        if (directoryRead === this.directoryGeneration) this.onDirectory(list)
      },
      connected: target => {
        // The peer can close after the handshake resolves but before the
        // continuation runs. Let this attempt fail so its retry isn't lost.
        if (channel.getState() !== 'connected') throw interrupted ?? new Error('主机连接已中断。')
        entry.host = target
        update('connected')
      },
      failed: (error, stage) => update('error', connectionIssue(error, stage, this.direct), stage),
    })
    const entry: Entry = {
      host, client: channel, recovery, state: 'connecting',
      unsubscribe: channel.onState((state, error) => {
        if (channel === this.root && this.closingRoot) return
        if (state === 'connecting' || state === 'connected') {
          // Managed attempts publish readiness after connect() resolves and the
          // fresh Host is installed. Also reflect out-of-band transport recovery.
          if (!recovery.inFlight) {
            if (state === 'connected') recovery.recovered()
            if (entry.state !== state) update(state)
          }
        } else if (state === 'disconnected' || state === 'error') {
          // The in-flight rejection is handled by HostReconnect exactly once.
          if (recovery.inFlight && error) interrupted = error
          if (state === 'error' && recovery.inFlight) return
          update(state, error && connectionIssue(error, 'host', this.direct))
          recovery.schedule(error)
        }
      }),
    }
    this.entries.set(id, entry)
    recovery.watch(host)
    this.publish()
    return entry
  }

  async open(host: RemoteHostInfo, refresh = false): Promise<RemoteClient> {
    let entry = this.entries.get(host.deviceId)
    if (entry && !sameHost(entry.host, host)) {
      void this.remove(host.deviceId)
      entry = undefined
    }
    entry ??= this.add(host)
    if (entry.state !== 'connected') await entry.recovery.retry(refresh ? undefined : host)
    if (this.entries.get(host.deviceId) !== entry || entry.state !== 'connected' || entry.client.getState() !== 'connected') {
      throw new Error(entry.error ?? '主机连接已中断。')
    }
    return entry.client
  }

  /** A restarted Relay can lose multi-host support. Dispose obsolete watchers
   * before the next retry can compete with the selected Host's single socket. */
  reconcileRelay(selected?: RemoteHostInfo) {
    if (this.root.supportsMultiHost !== false || !this.channels.some(item => item.client !== this.root)) return
    for (const item of this.channels) {
      if (item.client === this.root && selected && sameHost(item.host, selected)) continue
      void this.remove(item.host.deviceId)
    }
    if (selected && !this.has(selected)) void this.open(selected, true).catch(() => {})
  }

  online = () => {
    for (const entry of this.entries.values()) {
      if (entry.state !== 'connected') entry.recovery.schedule()
    }
  }

  async remove(id: string) {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    entry.recovery.clear()
    entry.unsubscribe()
    this.publish()
    if (entry.client === this.root) {
      this.closingRoot ??= this.root.disconnect().catch(() => {}).finally(() => { this.closingRoot = undefined })
      await this.closingRoot
    } else entry.client.dispose()
  }

  async clear() {
    await Promise.all([...this.entries.keys()].map(id => this.remove(id)))
  }
}
