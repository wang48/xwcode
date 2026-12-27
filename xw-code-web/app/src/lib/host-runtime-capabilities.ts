import type { AgentBackendStatus, HostCapabilitySupport, HostRuntimeCapabilities, SessionInfo } from './types.js'

// v1 declares this set of extensions as a whole. A process without the marker
// may still implement some of them, as earlier XW releases did.
export const hostExtension = {
  declaration: 'xw.host-capabilities.v1',
  codexSubmit: 'xw.codex.submit-input.v1',
  codexNativeQueue: 'xw.codex.native-queue.v1',
  codexQueueManagement: 'xw.codex.queue-management.v1',
  codexServiceTier: 'xw.codex.service-tier.v1',
  codexQuota: 'xw.codex.account-quota.v1',
  dshQuota: 'xw.dsh.account-quota.v1',
  claudeInput: 'xw.claude.input.v1',
  claudeDesktop: 'xw.claude.desktop.v1',
  claudeDesktopText: 'xw.claude.desktop-text.v1',
} as const

export function readHostRuntimeCapabilities(hostDeviceId: string, capabilities: readonly string[]): HostRuntimeCapabilities {
  const declared = capabilities.includes(hostExtension.declaration)
  function support(capability: string): HostCapabilitySupport {
    if (capabilities.includes(capability)) return 'supported'
    return declared ? 'unsupported' : 'unknown'
  }
  return {
    hostDeviceId,
    codexSubmit: support(hostExtension.codexSubmit),
    codexNativeQueue: support(hostExtension.codexNativeQueue),
    codexQueueManagement: support(hostExtension.codexQueueManagement),
    codexServiceTier: support(hostExtension.codexServiceTier),
    codexQuota: support(hostExtension.codexQuota),
    dshQuota: support(hostExtension.dshQuota),
    claudeInput: support(hostExtension.claudeInput),
    claudeDesktop: support(hostExtension.claudeDesktop),
    claudeDesktopText: support(hostExtension.claudeDesktopText),
  }
}

export type ClaudeMode = 'unavailable' | 'read-only' | 'desktop-read-only' | 'desktop-text' | 'acp'

export function claudeMode(statuses: readonly AgentBackendStatus[], capabilities?: HostRuntimeCapabilities): ClaudeMode {
  if (!statuses.some(item => item.backend === 'claude' && item.available)) return 'unavailable'
  if (capabilities?.claudeInput !== 'supported') {
    return capabilities?.claudeDesktop === 'supported' ? 'desktop-read-only' : 'read-only'
  }
  // Existing writers without the optional text-only flag still support ACP.
  return capabilities.claudeDesktopText === 'supported' ? 'desktop-text' : 'acp'
}

/** A retained sidebar row must not silently switch to a CLI session or another worktree. */
export function sameClaudeDesktopSession(original: SessionInfo, row: SessionInfo | undefined): boolean {
  return !!row?.claudeDesktop && row.sessionId === original.sessionId &&
    row.workspaceId === original.workspaceId && row.cwd === original.cwd
}

export function canContinueClaude(mode: ClaudeMode, session: SessionInfo | undefined): boolean {
  return session?.backend === 'claude' && (mode === 'acp' || (mode === 'desktop-text' && session.claudeDesktop === true))
}
