interface Window {
  desktopShell?: {
    getHostStatus(): Promise<{ hostDeviceId?: string; updatePending?: boolean }>
    openCodexThread?(hostId: string, threadId: string): Promise<void>
  }
  desktopAppearance?: { theme: 'light' | 'dark' | null }
  desktopChrome?: {
    platform?: 'win32' | 'darwin'
    openMenu?(menu: 'file' | 'edit' | 'view' | 'help', x: number, y: number): Promise<void>
  }
  desktopSettings?: {
    reportPendingDrafts?(pending: boolean): void
    localServerState?(): Promise<'online' | 'stopped' | 'starting' | 'error'>
    open(section?: string): Promise<void>
    close(): Promise<void>
    onVisibilityChange?(callback: (section: string | null) => void): () => void
  }
}
