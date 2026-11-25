/** Shared agent types. */
export type AgentBackend =
  | 'dsh'
  | 'codex'
  | 'claude'
  | 'opencode'
  | 'cursor'
  | 'pi'
  | 'antigravity'
  | 'hermes'

export type InstallKind = 'npm' | 'brew' | 'winget' | 'official'

export interface InstallCommand {
  kind: InstallKind
  command: string
  args: string[]
  /** Extra human-readable note (never executed automatically). */
  note?: string
}

export interface AgentDefinition {
  backend: AgentBackend
  name: string
  /** Capability the agent offers through the Host protocol (informational). */
  capability: string
  /** Executable names to look for (first match wins). */
  binaries: string[]
  versionArgs: string[]
  /** First capture group is the semver. */
  versionPattern: RegExp
  /** npm package for latest/version comparison (optional). */
  npmPackage?: string
  /** Official install command per platform (`official` = manual download). */
  install?: Partial<Record<NodeJS.Platform, InstallCommand>>
  /** Official upgrade command per platform (falls back to install). */
  upgrade?: Partial<Record<NodeJS.Platform, InstallCommand>>
  /** Agent data/config directory (read-only; the daemon never writes it). */
  dataDirHint?: string
  docsUrl?: string
  notes?: string
}

export type AgentDetectStatus = 'installed' | 'outdated' | 'missing' | 'error'

export interface AgentStatus {
  backend: AgentBackend
  name: string
  installed: boolean
  status: AgentDetectStatus
  version?: string
  latest?: string
  path?: string
  /** Binary candidate name that resolved, e.g. `codex`. */
  binary?: string
  reason?: string
  docsUrl?: string
  notes?: string
  install?: InstallCommand
  upgrade?: InstallCommand
}

export interface AgentActionPlan {
  backend: AgentBackend
  action: 'install' | 'upgrade'
  command: InstallCommand
}
