/**
 * Process helpers: resolve CLI binaries across PATH/common install dirs and run
 * them with bounded timeouts, streaming output.
 *
 * Windows note: npm installs `.cmd`/`.ps1` shims next to the POSIX script. Node
 * cannot spawn a `.cmd` directly, so Windows commands run through `cmd.exe`
 * (shell) and each token is quoted. No shell is used on macOS/Linux.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'

export interface ResolvedBinary {
  /** Executable to spawn (`.exe`/`.cmd` path when found, else the bare name). */
  command: string
  /** True when `command` is a Windows shell shim. */
  shellShim: boolean
  /** How the binary was found (PATH vs common install dir). */
  source: 'path' | 'common'
}

const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat', '.ps1', '']
const UNIX_EXTENSIONS = ['']

function executableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    accessSync(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK)
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

// Explorer does not inherit Codex's private PATH. WindowsApps itself is often
// not enumerable, but the current user's registered package names are readable.
function registeredCodexPackages(env: NodeJS.ProcessEnv): string {
  if (!env.SystemRoot || !isAbsolute(env.SystemRoot)) return ''
  try {
    return execFileSync(join(env.SystemRoot, 'System32', 'reg.exe'), [
      'query', 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages',
      '/f', 'OpenAI.Codex_*', '/k',
    ], { encoding: 'utf8', windowsHide: true, timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}

// The app's and the shell's Codex installations can expose different models
// and thread formats. Use the desktop runtime when it is available.
export function codexAppServerCandidates(configured: string, bundled: string[], env = process.env, platform = process.platform,
  readPackages = registeredCodexPackages): string[] {
  if (configured !== 'codex') return [configured]
  const candidates = new Set<string>()
  const add = (candidate: string | undefined) => {
    if (candidate && isAbsolute(candidate) && executableFile(candidate, platform)) candidates.add(candidate)
  }
  add(env.CODEX_APP_RUNTIME_CLI_PATH)
  if (platform === 'win32' && !candidates.size) {
    // Only use the official package family under the protected installation
    // directory. Never run an executable path supplied by a user registry key.
    const programs = env.ProgramW6432 || env.ProgramFiles
    if (programs && isAbsolute(programs)) {
      const packages = readPackages(env).split(/\r?\n/).map(line => line.slice(line.lastIndexOf('\\') + 1))
        .filter(name => /^OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64|x86|neutral)__2p2nqsd0c76g0$/i.test(name))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      for (const name of packages) add(join(programs, 'WindowsApps', name, 'app', 'resources', 'codex.exe'))
    }
  }
  if (platform === 'darwin') {
    for (const base of [join(env.HOME || homedir(), 'Applications'), '/Applications']) {
      const resources = join(base, 'Codex.app', 'Contents', 'Resources')
      const cli = join(resources, 'codex-cli')
      try {
        const manifest = JSON.parse(readFileSync(join(cli, 'codex-package.json'), 'utf8'))
        if (typeof manifest.entrypoint === 'string') add(join(cli, manifest.entrypoint))
      } catch {
        // Earlier bundles ship the executable directly under Resources.
      }
      add(join(resources, 'codex'))
    }
  }
  // Upstream also knows ChatGPT.app's manifest and versioned Windows builds.
  for (const candidate of bundled) add(candidate)
  if (platform === 'win32') {
    add(resolveBinary('codex.exe', { env, platform })?.command)
    // App Server uses spawn without a shell and cannot launch an npm .cmd shim.
    const dirs = [...(env.PATH ?? env.Path ?? '').split(delimiter), ...commonInstallDirs(platform, env)]
    for (const dir of new Set(dirs.filter(Boolean))) {
      const vendor = join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${process.arch}`, 'vendor')
      try {
        for (const triple of readdirSync(vendor)) add(join(vendor, triple, 'codex', 'codex.exe'))
      } catch {
        // This PATH entry is not an npm Codex installation.
      }
    }
  } else {
    add(resolveBinary('codex', { env, platform })?.command)
  }
  candidates.add(configured)
  return [...candidates]
}

/** Extra install directories that are often missing from a GUI process PATH. */
export function commonInstallDirs(platform: NodeJS.Platform = process.platform, env = process.env): string[] {
  const home = env.USERPROFILE ?? env.HOME ?? homedir()
  if (platform === 'win32') {
    return [
      env.APPDATA ? join(env.APPDATA, 'npm') : join(home, 'AppData', 'Roaming', 'npm'),
      env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs') : join(home, 'AppData', 'Local', 'Programs'),
      join(home, '.local', 'bin'),
      join(home, '.cargo', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, 'scoop', 'shims'),
      'C:\\Program Files\\nodejs',
    ]
  }
  return [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/usr/bin',
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, '.bun', 'bin'),
  ]
}

/** Resolve an executable name to the first matching file in PATH/common dirs. */
export function resolveBinary(
  name: string,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): ResolvedBinary | undefined {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const extensions = platform === 'win32' ? WINDOWS_EXTENSIONS : UNIX_EXTENSIONS
  const dirs: Array<{ dir: string; source: 'path' | 'common' }> = []
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (dir.length > 0) dirs.push({ dir, source: 'path' })
  }
  for (const dir of commonInstallDirs(platform, env)) dirs.push({ dir, source: 'common' })
  const seen = new Set<string>()
  for (const { dir, source } of dirs) {
    if (seen.has(dir)) continue
    seen.add(dir)
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`)
      if (!executableFile(candidate, platform)) continue
      return {
        command: candidate,
        shellShim: platform === 'win32' && /\.(cmd|bat|ps1)$/iu.test(candidate),
        source,
      }
    }
  }
  return undefined
}

export interface SpawnCommandOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  signal?: AbortSignal
  /** Receives stdout/stderr chunks as decoded text (line buffering is caller's job). */
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void
}

export interface CommandResult {
  command: string
  args: string[]
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** Spawn one command with a bounded timeout and optional output streaming. */
export function spawnCommand(
  command: string,
  args: readonly string[],
  options: SpawnCommandOptions = {},
): Promise<CommandResult> {
  const platform = process.platform
  const useShell = platform === 'win32' && /\.(cmd|bat)$/iu.test(command)
  const child = useShell
    ? spawn([quoteWindowsToken(command), ...args.map(quoteWindowsToken)].join(' '), {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: true,
      })
    : spawn(command, [...args], {
        cwd: options.cwd,
        env: options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
  return collectChild(child, { command, args: [...args], options })
}

/** Spawn a long-lived child (JSON-RPC runtimes); caller owns stdio. */
export function spawnLongLived(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): ChildProcess {
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/iu.test(command)
  if (useShell) {
    return spawn([quoteWindowsToken(command), ...args.map(quoteWindowsToken)].join(' '), {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true,
    })
  }
  return spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

function collectChild(
  child: ChildProcess,
  context: { command: string; args: string[]; options: SpawnCommandOptions },
): Promise<CommandResult> {
  const { command, args, options } = context
  let stdout = ''
  let stderr = ''
  let timedOut = false
  return new Promise<CommandResult>((resolve, reject) => {
    const timer = options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true
          child.kill('SIGTERM')
          setTimeout(() => child.kill('SIGKILL'), 2_000).unref()
        }, options.timeoutMs)
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      child.kill('SIGTERM')
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdout += text
      options.onOutput?.(text, 'stdout')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stderr += text
      options.onOutput?.(text, 'stderr')
    })
    child.on('error', error => {
      cleanup()
      reject(error)
    })
    child.on('close', (code, signal) => {
      cleanup()
      resolve({ command, args, code, signal, stdout, stderr, timedOut })
    })
  })
}

/** Quote one token for a Windows `cmd.exe` command line. */
export function quoteWindowsToken(token: string): string {
  if (token.length === 0) return '""'
  if (!/[\s"&|<>^()%]/u.test(token)) return token
  return `"${token.replace(/"/gu, '""')}"`
}

/** Pick the first existing path from a candidate list. */
export function firstExisting(candidates: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate.length > 0 && existsSync(candidate)) return candidate
  }
  return undefined
}

const terminatingChildren = new WeakSet<ChildProcess>()

/** Kill a long-lived child and ignore already-exited processes. */
export function killChild(child: ChildProcess | undefined): void {
  if (child === undefined || child.exitCode !== null || child.signalCode !== null || terminatingChildren.has(child)) return
  // killed means a signal was sent, not that the process exited. JsonRpcPeer
  // has already sent SIGTERM before its caller reaches this cleanup.
  terminatingChildren.add(child)
  if (!child.killed) child.kill('SIGTERM')
  const cleanup = () => {
    clearTimeout(timer)
    child.off('exit', cleanup)
    terminatingChildren.delete(child)
  }
  const timer = setTimeout(() => {
    cleanup()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 2_000)
  child.once('exit', cleanup)
  timer.unref()
}
