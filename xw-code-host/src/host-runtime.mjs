import { HostPluginRuntime as UpstreamRuntime } from '../vendor/ds-harness-remote/dist/service.js'
import { hostExtension } from '../../xw-code-web/app/src/lib/host-runtime-capabilities.ts'

export class HostPluginRuntime extends UpstreamRuntime {
  hostCapabilities() {
    const capabilities = [...super.hostCapabilities(), hostExtension.declaration]
    // Describe the installed bridges. Login, the native queue and a particular
    // thread's write state still determine what a request can actually do.
    if (this.codex.status().enabled) {
      capabilities.push(hostExtension.codexSubmit, hostExtension.codexNativeQueue, hostExtension.codexQueueManagement, hostExtension.codexQuota)
    }
    if (this.localGateway?.supportsCarrier === true) capabilities.push(hostExtension.dshQuota)
    if (capabilities.includes('agent.acp.claude.v1')) capabilities.push(hostExtension.claudeInput)
    return capabilities
  }
}
