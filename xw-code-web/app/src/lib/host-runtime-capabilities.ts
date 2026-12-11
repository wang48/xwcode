import type { HostCapabilitySupport, HostRuntimeCapabilities } from './types.js'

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
  }
}
