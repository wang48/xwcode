// Loaded by the installed Harness web runtime through a process-local Cordis patch.
import host from './standalone.cjs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export const name = 'xw-code-host'

// Resolve the active adapter's effective endpoint and credential reference together,
// including profile overrides and the launch environment used by Harness itself.
async function apiWalletConnection(context) {
  const provider = context.get('llm')?.listConfigurableProviders?.().find(row => row.provider === 'deepseek-official')
  if (!provider) return null
  const entry = Array.from(context.get('loader')?.entries() ?? []).find(row =>
    row.options.id === provider.settingsNs && row.options.name === '@deepseek-ai/dsh-llm-deepseek-api-key')
  const fiber = entry?.fiber
  if (!fiber?.effectiveConfig) return null
  const resolve = createRequire(process.argv[1]).resolve
  const adapterFile = resolve('@deepseek-ai/dsh-llm-deepseek-api-key')
  const dependency = createRequire(adapterFile).resolve
  const [adapter, launch, protocol] = await Promise.all([
    import(pathToFileURL(adapterFile).href),
    import(pathToFileURL(dependency('@deepseek-ai/dsh-launch-environment')).href),
    import(pathToFileURL(dependency('@deepseek-ai/dsh-llm-deepseek')).href),
  ])
  const environment = launch.launchEnvironmentOf(fiber.ctx)
  // Older Harness releases expose the route and credential reference on the adapter.
  if (typeof adapter.plainOptions === 'function' && typeof adapter.resolveAdapterOptions === 'function' &&
      typeof protocol.resolveDeepSeekApiKey === 'function') {
    const route = adapter.resolveAdapterOptions(adapter.plainOptions(fiber.effectiveConfig), environment)
    return { baseURL: route.baseURL, readKey: () => protocol.resolveDeepSeekApiKey(fiber.ctx, route.apiKeyEnv) }
  }
  // Newer releases share the route resolver and authorize individual requests through deepseekAuth.
  const { baseURL } = protocol.resolveAdapterOptions(protocol.plainOptions(fiber.effectiveConfig), environment)
  return { baseURL, auth: fiber.ctx.get('deepseekAuth') }
}

export function apply(ctx) {
  ctx.inject(['typertGateway', 'connection'], async context => {
    const carrier = new host.TypertGatewaySwitch(context.get('typertGateway'))
    if (!carrier.supportsCarrier()) throw new Error('Installed DSH has no compatible session gateway')
    let Peer
    try {
      const resolve = createRequire(process.argv[1]).resolve
      Peer = host.ownerPeerConstructor(await import(pathToFileURL(resolve('@deepseek-ai/dsh-client-connection')).href))
    } catch { /* Some releases provide peers through the connection service. */ }
    const makePeer = host.createOwnerPeerFactory(context, Peer, context.get('connection'))
    const owner = makePeer()
    if (!owner) throw new Error('Installed DSH cannot create a local session peer')
    const externalTitles = new Map()
    const local = peer => ({ ...carrier.local(peer), apiWalletConnection: () => apiWalletConnection(context),
      externalTitles, sessionHeader: async id => (await context.get('sessionPersistence')?.stat(id, {signal:peer.signal}))?.header })
    const gateway = local(owner)
    gateway.onSessionEvent = (listener) => context.on('session/event', listener, { global: true })
    gateway.createPeer = () => {
      const peer = makePeer()
      if (!peer) throw new Error('Could not create a DSH session peer')
      return { ...local(peer), dispose: async () => { await peer.dispose?.() } }
    }
    context.effect(() => () => owner.dispose?.(), 'Remote Console session peer')
    await host.startHost(gateway)
  })
}
