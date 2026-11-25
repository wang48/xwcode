/** Agent install/upgrade: plan first, stream official commands, never sudo. */
import { planAgentAction } from './registry.ts'
import type { AgentActionPlan } from './types.ts'
import { spawnCommand } from '../util/proc.ts'

export interface ManageOptions {
  platform?: NodeJS.Platform
  dryRun?: boolean
  /** Explicit confirmation (CLI `--yes`, API `confirm: true`). */
  confirm?: boolean
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
  cwd?: string
  signal?: AbortSignal
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void
}

export interface ManageResult {
  plan: AgentActionPlan
  dryRun: boolean
  code?: number | null
  stdout?: string
  stderr?: string
  timedOut?: boolean
}

const DEFAULT_INSTALL_TIMEOUT_MS = 10 * 60_000

/**
 * Run an install/upgrade through the official command registry.
 *
 * - `dryRun` returns the plan without spawning anything.
 * - Without `confirm` the call is refused (no implicit installs).
 * - Output is streamed line by line to `onLine` (SSE/CLI logs).
 * - No sudo, no silent global writes beyond the official package manager.
 */
export async function manageAgent(
  backend: string,
  action: 'install' | 'upgrade',
  options: ManageOptions = {},
): Promise<ManageResult> {
  const plan = planAgentAction(backend, action, options.platform ?? process.platform)
  if (options.dryRun === true) return { plan, dryRun: true }
  if (options.confirm !== true) {
    throw new Error(`Refusing to ${action} ${backend} without explicit confirmation (--yes / confirm: true).`)
  }
  const result = await spawnCommand(plan.command.command, plan.command.args, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
    timeoutMs: options.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.onLine === undefined ? {} : {
      onOutput: (chunk, stream) => {
        for (const line of chunk.split(/\r?\n/u)) {
          if (line.length > 0) options.onLine!(line, stream)
        }
      },
    }),
  })
  return {
    plan,
    dryRun: false,
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
  }
}

/** Human-readable command line for logs/README (never executed). */
export function formatCommand(plan: AgentActionPlan): string {
  const { command, args } = plan.command
  return [command, ...args].map(token => (/[\s"]/u.test(token) ? JSON.stringify(token) : token)).join(' ')
}
