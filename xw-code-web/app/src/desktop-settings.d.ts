interface Window {
  desktopAppearance?: { theme: 'light' | 'dark' | null }
  desktopChrome?: {
    openMenu(menu: 'file' | 'edit' | 'view' | 'help', x: number, y: number): Promise<void>
  }
  desktopSettings?: {
    open(section?: string): Promise<void>
    close(): Promise<void>
    onVisibilityChange?(callback: (section: string | null) => void): () => void
  }
}
