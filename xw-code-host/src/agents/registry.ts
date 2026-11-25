/** Agent registry: display metadata, version parsing, official install/upgrade commands. */
import type { AgentBackend, AgentDefinition, AgentActionPlan, InstallCommand } from './types.ts'

const SEMVER = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/u

/**
 * Only official, user-visible commands are registered here. The daemon never
 * packages binaries itself, never runs sudo, and never writes agent data.
 * Commands are executed only after an explicit confirmation (`--yes` / API
 * `confirm: true`), and dry-run always prints them instead.
 */
export const AGENT_DEFINITIONS: readonly AgentDefinition[] = [
  {
    backend: 'dsh',
    name: 'DeepSeek Harness',
    capability: 'harness.remote.v3',
    binaries: ['dsh'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    dataDirHint: 'DSH profile (installed via the official DSH Desktop/CLI installer)',
    docsUrl: 'https://github.com/deepseek-ai/deepseek-harness',
    notes: 'DSH itself is installed by its official Desktop/CLI installer; the daemon only detects it.',
  },
  {
    backend: 'codex',
    name: 'Codex CLI',
    capability: 'codex.appserver.v1',
    binaries: ['codex'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    npmPackage: '@openai/codex',
    install: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', '@openai/codex'], note: 'Requires a Codex login afterwards (codex login).' },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', '@openai/codex'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', '@openai/codex'] },
    },
    upgrade: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', '@openai/codex@latest'] },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', '@openai/codex@latest'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', '@openai/codex@latest'] },
    },
    notes: 'Detected via `codex --version`; sessions are read through `codex app-server`.',
  },
  {
    backend: 'claude',
    name: 'Claude Code',
    capability: 'agent.acp.claude.v1',
    binaries: ['claude'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    npmPackage: '@anthropic-ai/claude-code',
    install: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code'] },
    },
    upgrade: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code@latest'] },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code@latest'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', '@anthropic-ai/claude-code@latest'] },
    },
    notes: 'ACP runtime needs the local adapter @agentclientprotocol/claude-agent-acp (installed under .work-agents, never global).',
  },
  {
    backend: 'opencode',
    name: 'OpenCode',
    capability: 'agent.acp.opencode.v1',
    binaries: ['opencode'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    npmPackage: 'opencode-ai',
    install: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', 'opencode-ai'] },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', 'opencode-ai'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', 'opencode-ai'] },
    },
    upgrade: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', 'opencode-ai@latest'] },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', 'opencode-ai@latest'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', 'opencode-ai@latest'] },
    },
    notes: 'Detected via `opencode --version`; ACP sessions use `opencode acp`.',
  },
  {
    backend: 'cursor',
    name: 'Cursor CLI',
    capability: 'agent.acp.cursor.v1',
    binaries: ['agent', 'cursor-agent'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    install: {
      darwin: { kind: 'official', command: 'curl', args: ['-fsSL', 'https://cursor.com/install', '-o', 'cursor-install.sh'], note: 'Official Cursor installer; review the script before running it.' },
      linux: { kind: 'official', command: 'curl', args: ['-fsSL', 'https://cursor.com/install', '-o', 'cursor-install.sh'], note: 'Official Cursor installer; review the script before running it.' },
    },
    notes: 'Official Cursor ACP adapter; login is required on the Host.',
  },
  {
    backend: 'pi',
    name: 'Pi',
    capability: 'agent.acp.pi.v1',
    binaries: ['pi-acp'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    npmPackage: '@earendil-works/pi-coding-agent',
    install: {
      win32: { kind: 'npm', command: 'npm', args: ['install', '-g', '@earendil-works/pi-coding-agent', 'pi-acp'] },
      darwin: { kind: 'npm', command: 'npm', args: ['install', '-g', '@earendil-works/pi-coding-agent', 'pi-acp'] },
      linux: { kind: 'npm', command: 'npm', args: ['install', '-g', '@earendil-works/pi-coding-agent', 'pi-acp'] },
    },
    notes: 'Configure Pi and complete a local conversation before remote use.',
  },
  {
    backend: 'antigravity',
    name: 'Antigravity',
    capability: 'agent.acp.antigravity.v1',
    binaries: ['antigravity'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    notes: 'Installed via the official Antigravity app; the daemon only detects its CLI.',
  },
  {
    backend: 'hermes',
    name: 'Hermes',
    capability: 'agent.acp.hermes.v1',
    binaries: ['hermes-agent-acp', 'hermes'],
    versionArgs: ['--version'],
    versionPattern: SEMVER,
    notes: 'Custom ACP backend; configure its command explicitly before enabling.',
  },
]

export function listAgentDefinitions(): readonly AgentDefinition[] {
  return AGENT_DEFINITIONS
}

export function getAgentDefinition(backend: string): AgentDefinition | undefined {
  return AGENT_DEFINITIONS.find(definition => definition.backend === backend)
}

/** First semver-looking version in command output. */
export function parseVersion(output: string, pattern: RegExp = SEMVER): string | undefined {
  const match = pattern.exec(output)
  return match?.[1]
}

/** Compare two simple semver strings (prerelease sorts before release). */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string): { parts: number[]; prerelease: string | undefined } => {
    const [core, prerelease] = value.split('-', 2)
    return {
      parts: (core ?? '').split('.').map(part => Number.parseInt(part, 10) || 0),
      prerelease,
    }
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.parts.length, b.parts.length); index += 1) {
    const diff = (a.parts[index] ?? 0) - (b.parts[index] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  if (a.prerelease === b.prerelease) return 0
  if (a.prerelease === undefined) return 1
  if (b.prerelease === undefined) return -1
  return a.prerelease < b.prerelease ? -1 : 1
}

/** Install/upgrade command for the current platform (or an explicit one). */
export function installCommandFor(
  definition: AgentDefinition,
  action: 'install' | 'upgrade',
  platform: NodeJS.Platform = process.platform,
): InstallCommand | undefined {
  const table = action === 'upgrade' ? definition.upgrade ?? definition.install : definition.install
  return table?.[platform] ?? undefined
}

/** Build the plan for a CLI/API action without running anything. */
export function planAgentAction(
  backend: string,
  action: 'install' | 'upgrade',
  platform: NodeJS.Platform = process.platform,
): AgentActionPlan {
  const definition = getAgentDefinition(backend)
  if (definition === undefined) {
    throw new Error(`Unknown agent backend: ${backend}`)
  }
  const command = installCommandFor(definition, action, platform)
  if (command === undefined) {
    throw new Error(`No official ${action} command is registered for ${backend} on ${platform}.`)
  }
  if (command.kind === 'official' && command.command.length === 0) {
    throw new Error(`The official ${action} for ${backend} requires a manual download (see ${definition.docsUrl ?? 'the vendor docs'}).`)
  }
  if (/\bsudo\b/u.test(command.command)) {
    throw new Error('Refusing to run sudo; install the agent manually with the official guide.')
  }
  return { backend: definition.backend, action, command }
}
