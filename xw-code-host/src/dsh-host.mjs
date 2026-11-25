// Loaded by the installed Harness web runtime through a process-local Cordis patch.
import host from './standalone.cjs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

export const name = 'xw-code-host'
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
    const gateway = carrier.local(owner)
    gateway.createPeer = () => {
      const peer = makePeer()
      if (!peer) throw new Error('Could not create a DSH session peer')
      return { ...carrier.local(peer), dispose: async () => { await peer.dispose?.() } }
    }
    context.effect(() => () => owner.dispose?.(), 'Remote Console session peer')
    await host.startHost(gateway)
  })
}
