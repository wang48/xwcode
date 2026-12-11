import { HostPluginRuntime as UpstreamRuntime } from '../vendor/ds-harness-remote/dist/service.js'
import { hostExtension } from '../../xw-code-web/app/src/lib/host-runtime-capabilities.ts'
import { createTaskPushReporter, harnessTaskListener } from './task-push.mjs'
import { createEvent } from '@dsh-remote/protocol'
import { observeCatalogChanges } from './catalog-changes.mjs'

export class HostPluginRuntime extends UpstreamRuntime {
  async start() {
    await super.start()
    const notify = (event, backend) => {
      if (!this.closed && this.connections.connectionCount()) {
        void this.connections.send(createEvent(event, { backend })).catch(() => {})
      }
    }
    // Only signal staleness. Peers read the complete, sanitized multi-window snapshot.
    this.codex.onAccountQuotaChanged = () => notify('xw.accountQuota.changed', 'codex')
    this.stopCatalogObserver ??= observeCatalogChanges({
      codexEnabled: this.codex.status().enabled,
      gateway: this.localGateway,
      notify: backend => notify('xw.catalog.changed', backend),
    })
    if (!this.serverApi || this.stopTaskObserver) return
    const report = createTaskPushReporter(this.serverApi, () =>
      !this.closed && this.serverApi.currentAuthorization() ? this.identity?.deviceId : undefined)
    this.codex.reportTask = report
    this.acp.reportTask = report
    this.stopTaskObserver = this.localGateway?.onSessionEvent?.(harnessTaskListener(report))
  }

  async close() {
    this.stopCatalogObserver?.()
    this.stopCatalogObserver = undefined
    this.stopTaskObserver?.()
    this.stopTaskObserver = undefined
    await super.close()
  }

  hostCapabilities() {
    const capabilities = [...super.hostCapabilities(), hostExtension.declaration]
    // Describe the installed bridges. Login, the native queue and a particular
    // thread's write state still determine what a request can actually do.
    if (this.codex.status().enabled) {
      capabilities.push(hostExtension.codexSubmit, hostExtension.codexNativeQueue, hostExtension.codexQueueManagement, hostExtension.codexQuota, hostExtension.codexServiceTier)
    }
    if (this.localGateway?.supportsCarrier === true) capabilities.push(hostExtension.dshQuota)
    if (capabilities.includes('agent.acp.claude.v1')) capabilities.push(hostExtension.claudeInput)
    return capabilities
  }
}
