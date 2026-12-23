export function unlockDesktopStore(directory: string, secret: string): void
export function desktopBootstrap(): Promise<{
  key: string
  endpoint: string
  account: string
  operation: 'authorize' | 'revoke' | 'run'
  deviceId?: string
  accessToken?: string
}>
