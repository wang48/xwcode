export function createLog(directory: string, name: string, limit?: number): {
  write(data: string | Uint8Array): void
  end(): Promise<void>
}
export function diagnosticOutput(disabled: boolean, source?: NodeJS.Process, channel?: 'stdout' | 'stderr'): (line: string) => void
