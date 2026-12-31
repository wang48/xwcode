interface DesktopServiceInfo {
  status: 'online' | 'stopped' | 'starting' | 'error'
  webOnline?: boolean
  hostOnline?: boolean
  urls?: string[]
  privateWorkspace?: boolean
}

interface DesktopUpdateState {
  phase: 'idle' | 'available' | 'downloading' | 'ready' | 'installing' | 'error' | 'manual'
  latestVersion?: string
  percent?: number
}

interface DesktopLocalHost {
  describe(): Promise<{ name: string; platform: string; online: boolean; harnessVersion?: string; clientVersion?: string }>
  open(): Promise<string>
  send(id: string, data: Uint8Array): Promise<void>
  close(id: string): void
  subscribe(receive: (id: string, data?: Uint8Array) => void): () => void
}

interface Window {
  desktopLocalHost?: DesktopLocalHost
  desktopClient?: {
    status(): Promise<{ phase: string; defaultAddress: string; configured: boolean; hasAddresses: boolean
      restoring?: boolean; restorationError?: string; computer?: string; privateWorkspace?: boolean
      route?: 'private' | 'running' | 'network' | 'paused' | 'locked' | 'paired' | 'direct'
      sharing?: 'active' | 'paused' | 'locked' | 'none' | 'lan'
      localHost?: { status: 'starting' | 'ready' | 'stopped' | 'error' | 'disabled' | 'missing'
        current: boolean; direct: boolean; backends: string[] } }>
    openThisComputer?(): Promise<void>
    openConsole(): Promise<void>
    connect(address: string): Promise<void>
  }
  desktopLoginServers?: {
    list?(): Promise<string[]>
    pick?(x: number, y: number): Promise<'current' | 'cancel' | 'switched'>
    connect(address: string): Promise<boolean>
  }
  desktopShell?: {
    getHostStatus(): Promise<{
      hostDeviceId?: string
      hostStatus?: string
      hostOnline?: boolean
      localHost?: boolean
      localHostSection?: string
      claudeDesktopSetup?: 'off' | 'unavailable' | 'enabled'
      updatePending?: boolean
      sharedDsh?: boolean
    }>
    openCodexThread?(hostId: string, threadId: string): Promise<void>
    openSharedDsh?(hostId: string): Promise<void>
  }
  desktopAppearance?: { theme: 'light' | 'dark' | null }
  desktopChrome?: {
    platform?: 'win32' | 'darwin'
    openMenu?(menu: 'file' | 'edit' | 'view' | 'connections' | 'help', x: number, y: number): Promise<void>
    onUpdate?(callback: (state: DesktopUpdateState) => void): () => void
    requestUpdate?(phase: 'available' | 'ready', version: string): Promise<void>
  }
  desktopHandoff?: {
    claudeStatus(hostId: string): Promise<{ available: boolean; reason?: string }>
    resumeClaude(hostId: string, nativeId: string, cwd: string, receipt: string): Promise<boolean>
  }
  desktopSettings?: {
    publishedHostIssue?(account: string, deviceId: string): Promise<string | undefined>
    confirmLogout?(): Promise<boolean>
    onReadHostDirectory?(callback: () => Promise<{
      endpoint: string; account: string; activeHostId?: string
      hosts: (import('./lib/types.js').HostDirectoryEntry & {
        connection?: 'connecting' | 'connected' | 'disconnected' | 'error'
      })[]
    } | null>): () => void
    onManagedHostRemoved?(callback: (target: {endpoint: string; account: string; deviceId: string}) => void): () => void
    takeWorkspaceComputer?(account: string): Promise<string | null | undefined>
    onOpenWorkspaceComputer?(callback: (target: {
      endpoint: string; account: string; deviceId: string; action: 'connect' | 'settings'
    }) => void): () => void
    reportPendingDrafts?(pending: boolean): void
    reportUnreadCount?(count: number): void
    localServerState?(): Promise<DesktopServiceInfo['status']>
    localServiceInfo?(): Promise<DesktopServiceInfo>
    open(section?: string): Promise<boolean | void>
    close(): Promise<void>
    onVisibilityChange?(callback: (section: string | null) => void): () => void
  }
}
