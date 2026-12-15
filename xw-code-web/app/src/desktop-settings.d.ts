interface DesktopServiceInfo {
  status: 'online' | 'stopped' | 'starting' | 'error'
  webOnline?: boolean
  hostOnline?: boolean
  urls?: string[]
}

interface DesktopUpdateState {
  phase: 'idle' | 'available' | 'downloading' | 'ready' | 'installing' | 'error' | 'manual'
  latestVersion?: string
  percent?: number
}

interface Window {
  desktopLoginServers?: {
    list?(): Promise<string[]>
    pick?(x: number, y: number): Promise<'current' | 'cancel' | 'switched'>
    connect(address: string): Promise<boolean>
  }
  desktopShell?: {
    getHostStatus(): Promise<{ hostDeviceId?: string; updatePending?: boolean; sharedDsh?: boolean }>
    openCodexThread?(hostId: string, threadId: string): Promise<void>
    openSharedDsh?(hostId: string): Promise<void>
  }
  desktopAppearance?: { theme: 'light' | 'dark' | null }
  desktopChrome?: {
    platform?: 'win32' | 'darwin'
    openMenu?(menu: 'file' | 'edit' | 'view' | 'help', x: number, y: number): Promise<void>
    onUpdate?(callback: (state: DesktopUpdateState) => void): () => void
    requestUpdate?(phase: 'available' | 'ready', version: string): Promise<void>
  }
  desktopSettings?: {
    onReadHostDirectory?(callback: () => Promise<{
      endpoint: string; account: string; activeHostId?: string
      hosts: import('./lib/types.js').HostDirectoryEntry[]
    } | null>): () => void
    onManagedHostRemoved?(callback: (target: {endpoint: string; account: string; deviceId: string}) => void): () => void
    reportPendingDrafts?(pending: boolean): void
    reportUnreadCount?(count: number): void
    localServerState?(): Promise<DesktopServiceInfo['status']>
    localServiceInfo?(): Promise<DesktopServiceInfo>
    open(section?: string): Promise<void>
    close(): Promise<void>
    onVisibilityChange?(callback: (section: string | null) => void): () => void
  }
}
