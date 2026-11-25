import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Use the original identity on upgrade, and the new name on a fresh install. */
export function hostPath(directory: string, suffix = ''): string {
  const current = join(directory, '.xw-code-host' + suffix)
  const legacy = join(directory, '.dsh-remote-host' + suffix)
  return !existsSync(current) && existsSync(legacy) ? legacy : current
}
