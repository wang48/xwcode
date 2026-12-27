import { HostPluginRuntime as UpstreamRuntime } from '../vendor/ds-harness-remote/dist/service.js'
import { ServerApiError } from '../vendor/ds-harness-remote/dist/server-api.js'
import { loadNodeRtcFactory } from '../vendor/ds-harness-remote/dist/werift-rtc.js'
import { desktopRtcFactory } from './desktop-rtc.mjs'
import { hostExtension } from '../../xw-code-web/app/src/lib/host-runtime-capabilities.ts'
import { createTaskPushReporter, harnessTaskListener } from './task-push.mjs'
import { createEvent } from '@dsh-remote/protocol'
import { observeCatalogChanges } from './catalog-changes.mjs'

export class HostPluginRuntime extends UpstreamRuntime {
  createServerConnection(identity) {
    const connection = super.createServerConnection(identity)
    if (this.rtc) connection.rtcFactoryProvider = async () => this.rtc
    return connection
  }

  async start() {
    if (!this.config.forceRelay) {
      this.rtc = await (process.env.XW_DESKTOP_RTC === '1'
        ? desktopRtcFactory(process, () => { this.config.forceRelay = true })
        : loadNodeRtcFactory({ routeTargets: [this.config.serverUrl] })).catch(() => undefined)
      // Never advertise a factory unless this runtime has a working carrier.
      if (!this.rtc) this.config.forceRelay = true
    }
    if (this.serverApi) {
      this.serverApi.fetchImplementation = (url, init) => fetch(url, { ...init, redirect: 'error' })
      if (this.rtc) {
        // The pinned responder otherwise treats every ICE error as empty ICE.
        // Remove only the rejected tunnel before it can select a different path.
        const credentials = this.serverApi.turnCredentials.bind(this.serverApi)
        this.serverApi.turnCredentials = async id => {
          const connection = this.serverConnection
          try { return await credentials(id) } catch (error) {
            if (error instanceof ServerApiError && (error.status === 401 || error.status === 403 ||
                ['AUTH_REQUIRED', 'AUTH_INVALID', 'ACCOUNT_AUTH_REQUIRED', 'TOKEN_EXPIRED', 'TOKEN_REUSED',
                  'DEVICE_NOT_FOUND', 'DEVICE_REVOKED', 'DEVICE_OWNERSHIP_REQUIRED', 'MEMBERSHIP_REQUIRED'].includes(error.code))) {
              await connection?.dropTunnel(id, error.code)
            }
            throw error
          }
        }
      }
      if (process.env.XW_DESKTOP_HOST === '1') {
        // The upstream fallback on refresh expiration is an anonymous register.
        // A joined computer needs fresh user consent instead.
        this.serverApi.register = async () => {
          throw new ServerApiError('ACCOUNT_AUTH_REQUIRED', 'Host authorization required', false)
        }
      }
    }
    // The pinned runtime otherwise starts ACP in the background after enabling
    // it. The first connected client can then cache an unavailable Claude for
    // the whole connection. Settle local discovery before advertising it.
    if (this.acp.enabledBackends().includes('claude')) await this.acp.start()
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
    try { await super.close() } finally { this.rtc?.close?.() }
  }

  hostCapabilities() {
    const capabilities = [...super.hostCapabilities(), hostExtension.declaration]
    // Describe the installed bridges. Login, the native queue and a particular
    // thread's write state still determine what a request can actually do.
    if (this.codex.status().enabled) {
      capabilities.push(hostExtension.codexSubmit, hostExtension.codexNativeQueue, hostExtension.codexQueueManagement, hostExtension.codexQuota, hostExtension.codexServiceTier)
    }
    if (this.localGateway?.supportsCarrier === true) capabilities.push(hostExtension.dshQuota)
    if (capabilities.includes('agent.acp.claude.v1')) {
      const mode = this.acp.desktopMode
      if (mode) capabilities.push(hostExtension.claudeDesktop)
      if (mode === 'text') capabilities.push(hostExtension.claudeDesktopText)
      if (mode !== 'read') capabilities.push(hostExtension.claudeInput)
      if (mode === 'read' || mode === 'text') return capabilities.filter(cap =>
        cap !== 'agent.acp.workspace-files.v1' && cap !== 'agent.acp.terminal.v1')
    }
    return capabilities
  }
}
