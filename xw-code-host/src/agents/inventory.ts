/** Agent inventory: locate binaries and read their versions (bounded, parallel). */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { compareVersions, listAgentDefinitions, parseVersion } from './registry.ts'
import type { AgentDefinition, AgentStatus } from './types.ts'
import { resolveBinary, spawnCommand, type ResolvedBinary } from '../util/proc.ts'

export interface InventoryDependencies {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  resolve?: (name: string) => ResolvedBinary | undefined
  runVersion?: (command: string, args: readonly string[], timeoutMs: number) => Promise<{
    code: number | null
    stdout: string
    stderr: string
    timedOut: boolean
  }>
  fetchLatest?: (npmPackage: string) => Promise<string | undefined>
  includeLatest?: boolean
  timeoutMs?: number
  concurrency?: number
}

const DEFAULT_VERSION_TIMEOUT_MS = 8_000
const DEFAULT_CONCURRENCY = 4

/** Detect every registered agent, returning status/version/path (read-only). */
export async function detectAgents(dependencies: InventoryDependencies = {}): Promise<AgentStatus[]> {
  const { workers, statuses } = startDetection(dependencies)
  await Promise.all(workers)
  return statuses
}

/** Share only overlapping startup and /agents probes within this Host. */
export function createHostAgentInventory(dependencies: Omit<InventoryDependencies, 'concurrency'> = {}) {
  let pending: Promise<AgentStatus[]> | undefined
  async function probe() {
    // A CLI can load its full runtime just to print a version. Keep at most
    // two in memory, including while a failed scan drains before a retry.
    const { workers, statuses } = startDetection({ ...dependencies, concurrency: 2 })
    for (const result of await Promise.allSettled(workers)) {
      if (result.status === 'rejected') throw result.reason
    }
    return statuses
  }
  return () => pending ??= probe().finally(() => { pending = undefined })
}

function startDetection(dependencies: InventoryDependencies) {
  const platform = dependencies.platform ?? process.platform
  const env = dependencies.env ?? process.env
  const resolve = dependencies.resolve
    ?? ((name: string) => resolveBinary(name, { platform, env }))
  const runVersion = dependencies.runVersion
    ?? (async (command, args, timeoutMs) => {
      const result = await spawnCommand(command, args, {
        timeoutMs,
        env,
      })
      return { code: result.code, stdout: result.stdout, stderr: result.stderr, timedOut: result.timedOut }
    })
  const fetchLatest = dependencies.fetchLatest ?? ((npmPackage: string) => npmLatestVersion(npmPackage, env))
  const timeoutMs = dependencies.timeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS
  const concurrency = Math.max(1, dependencies.concurrency ?? DEFAULT_CONCURRENCY)

  const definitions = listAgentDefinitions()
  const statuses: AgentStatus[] = new Array(definitions.length)
  let index = 0
  async function worker(): Promise<void> {
    while (index < definitions.length) {
      const current = index
      index += 1
      statuses[current] = await detectOne(definitions[current]!, {
        platform,
        env,
        resolve,
        runVersion,
        fetchLatest,
        includeLatest: dependencies.includeLatest === true,
        timeoutMs,
      })
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, definitions.length) }, () => worker())
  return { workers, statuses }
}

interface DetectOneContext {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  resolve: (name: string) => ResolvedBinary | undefined
  runVersion: NonNullable<InventoryDependencies['runVersion']>
  fetchLatest: (npmPackage: string) => Promise<string | undefined>
  includeLatest: boolean
  timeoutMs: number
}

async function detectOne(definition: AgentDefinition, context: DetectOneContext): Promise<AgentStatus> {
  const base: AgentStatus = {
    backend: definition.backend,
    name: definition.name,
    installed: false,
    status: 'missing',
    ...(definition.docsUrl === undefined ? {} : { docsUrl: definition.docsUrl }),
    ...(definition.notes === undefined ? {} : { notes: definition.notes }),
  }
  // The install command is advisory: the API/CLI still requires confirmation.
  let resolved: ResolvedBinary | undefined
  let binaryName: string | undefined
  for (const binary of definition.binaries) {
    resolved = context.resolve(binary)
    if (resolved !== undefined) {
      binaryName = binary
      break
    }
  }
  if (definition.backend === 'dsh' && resolved === undefined) {
    const installDir = dshInstallDir(context.env);
    if (installDir !== undefined) {
      return {
        ...base,
        installed: true,
        status: 'installed',
        path: installDir,
        reason: 'DSH Desktop installation detected (no `dsh` CLI on PATH).',
      }
    }
  }
  if (resolved === undefined) {
    return {
      ...base,
      status: 'missing',
      reason: `No ${definition.binaries.join('/')} executable found in PATH or common install dirs.`,
    }
  }

  const versionResult = await context.runVersion(resolved.command, definition.versionArgs, context.timeoutMs).catch(error => ({
    code: -1,
    stdout: '',
    stderr: error instanceof Error ? error.message : String(error),
    timedOut: false,
  }))
  const version = parseVersion(`${versionResult.stdout}\n${versionResult.stderr}`, definition.versionPattern)
  if (version === undefined) {
    return {
      ...base,
      installed: true,
      status: 'error',
      path: resolved.command,
      ...(binaryName === undefined ? {} : { binary: binaryName }),
      reason: versionResult.timedOut
        ? `\`${binaryName ?? definition.binaries[0]} ${definition.versionArgs.join(' ')}\` timed out.`
        : `Could not parse a version from \`${binaryName ?? definition.binaries[0]} ${definition.versionArgs.join(' ')}\`.`
        + (versionResult.stderr.trim().length > 0 ? ` ${versionResult.stderr.trim().slice(0, 200)}` : ''),
    }
  }

  let latest: string | undefined
  if (context.includeLatest && definition.npmPackage !== undefined) {
    latest = await context.fetchLatest(definition.npmPackage)
  }
  const outdated = latest !== undefined && compareVersions(version, latest) < 0
  return {
    backend: definition.backend,
    name: definition.name,
    installed: true,
    status: outdated ? 'outdated' : 'installed',
    version,
    ...(latest === undefined ? {} : { latest }),
    path: resolved.command,
    ...(binaryName === undefined ? {} : { binary: binaryName }),
    ...(outdated ? { reason: `A newer npm release exists (${latest}).` } : {}),
    ...(definition.docsUrl === undefined ? {} : { docsUrl: definition.docsUrl }),
    ...(definition.notes === undefined ? {} : { notes: definition.notes }),
  }
}

/** Locate a typical DSH Desktop profile/installation (informational only). */
export function dshInstallDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const home = env.USERPROFILE ?? env.HOME ?? homedir()
  const candidates = [
    env.DSH_HOME,
    join(home, '.dsh'),
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness') : undefined,
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'DeepSeek Harness') : undefined,
    '/Applications/DeepSeek Harness.app',
  ]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.length > 0 && existsSync(candidate)) return candidate
  }
  return undefined
}

/** npm dist-tag lookup for the latest version (network; bounded; optional). */
export async function npmLatestVersion(npmPackage: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  try {
    const result = await spawnCommand('npm', ['view', npmPackage, 'version'], {
      env,
      timeoutMs: 25_000,
    })
    if (result.code !== 0) return undefined
    return parseVersion(result.stdout)
  } catch {
    return undefined
  }
}
