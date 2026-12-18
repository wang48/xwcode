import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

test('Host releases unclaimed Codex and ACP data without another request', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xw-host-lifecycle-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  const vendor = resolve(import.meta.dirname, '../../xw-code-web/app/src/vendor')
  const entry = join(dir, 'domain.cjs')
  await build({
    stdin:{
      resolveDir:resolve(import.meta.dirname, '..'),
      contents:`
        export { CodexRemoteDomain } from './src/codex-domain.mjs'
        export { AcpRemoteGateway } from './src/claude-gateway.mjs'
        export { TRANSFER_IDLE_MS } from '@dsh-remote/protocol'
      `,
    },
    bundle:true, outfile:entry, platform:'node', format:'cjs',
    banner:{js:"const bundleUrl = require('node:url').pathToFileURL(__filename).href;"},
    define:{'import.meta.url':'bundleUrl'},
    alias:{
      '@dsh-remote/client-core':join(vendor, 'client-core/codex-client.ts'),
      '@dsh-remote/protocol':join(vendor, 'protocol/index.ts'),
    },
  })
  const {CodexRemoteDomain, AcpRemoteGateway, TRANSFER_IDLE_MS} = (await import(pathToFileURL(entry).href)).default
  const logger = {info() {}, warn() {}}
  const payload = 'x'.repeat(2 * 1024 * 1024)
  function fixture() {
    const domain = new CodexRemoteDomain({enabled:true}, logger)
    domain.sharedAppServer = false
    const encoded: string[] = []
    let release!: () => void
    const gate = new Promise<void>(done => { release = done })
    domain.call = async (_: string, {params}: {params:{threadId:string}}) => {
      const id = params.threadId
      if (id === 'slow') await gate
      return {toJSON() {
        encoded.push(id)
        return {thread:{id, text:payload}}
      }}
    }
    const peer = domain.createPeer({connectionId:'reader', peerDeviceId:'phone'}, async () => {})
    function start(threadId: string, append = true) {
      const id = {transferId:randomUUID()}
      const bytes = Buffer.from(JSON.stringify({method:'thread/read', params:{threadId, includeTurns:true}}))
      const upload = () => peer.appendTransfer({...id, index:0, data:bytes.toString('base64')})
      peer.openTransfer({...id, totalBytes:bytes.length, totalChunks:1})
      if (append) upload()
      return {id, upload}
    }
    return {peer, encoded, release, start}
  }

  await t.test('close during commit skips late serialization and preserves concurrent reads', async () => {
    const {peer, encoded, release, start} = fixture()
    const slow = start('slow').id
    const late = assert.rejects(peer.commitTransfer(slow), {code:'TRANSFER_NOT_FOUND'})
    const fast = start('fast').id
    const result = peer.commitTransfer(fast)
    assert.equal(peer.closeTransfer(slow).closed, true)
    assert.equal(peer.closeTransfer(slow).closed, false)
    assert.throws(() => peer.openTransfer({...slow, totalBytes:1, totalChunks:1}), {code:'REQUEST_CONFLICT'})
    await assert.rejects(peer.commitTransfer(slow), {code:'REQUEST_CONFLICT'})
    release()
    await late
    const descriptor = await result
    assert.equal(descriptor.kind, 'chunked')
    assert.deepEqual(encoded, ['fast'])
    assert.deepEqual([...peer.outgoingTransfers.keys()], [fast.transferId])
    const chunks: Buffer[] = []
    for (let index = 0; index < descriptor.totalChunks; index++) {
      chunks.push(Buffer.from(peer.readTransfer({...fast, index}).data, 'base64'))
    }
    assert.equal(JSON.parse(Buffer.concat(chunks).toString()).thread.text, payload)
    assert.equal(peer.outgoingTransfers.get(fast.transferId).bytes.byteLength, 0)
    assert.equal(peer.closeTransfer(fast).closed, true)
    assert.equal(peer.openTransfer({...slow, totalBytes:1, totalChunks:1}).opened, true)
    await peer.closeAll()
  })

  await t.test('stream failure and peer disconnect discard outstanding commits', async () => {
    for (const method of ['failStreams', 'closeAll']) {
      const {peer, encoded, release, start} = fixture()
      const late = assert.rejects(peer.commitTransfer(start('slow').id), {code:'TRANSFER_NOT_FOUND'})
      await peer.commitTransfer(start('ready').id)
      start('pending')
      await peer[method]()
      release()
      await late
      assert.deepEqual(encoded, ['ready'])
      assert.equal(peer.incomingTransfers.size, 0)
      assert.equal(peer.outgoingTransfers.size, 0)
      if (method === 'failStreams') assert.equal((await peer.commitTransfer(start('again').id)).kind, 'chunked')
      await peer.closeAll()
    }
  })

  await t.test('idle cleanup respects the last append or read for each transfer', async t => {
    t.mock.timers.enable({apis:['Date', 'setTimeout'], now:1700000000000})
    const {peer, start} = fixture()
    await peer.commitTransfer(start('untouched').id)
    const active = start('active').id
    await peer.commitTransfer(active)
    start('waiting')
    const incoming = start('upload', false)
    t.mock.timers.tick(TRANSFER_IDLE_MS / 2)
    incoming.upload()
    peer.readTransfer({...active, index:0})
    t.mock.timers.tick(TRANSFER_IDLE_MS / 2 + 1)
    assert.deepEqual([...peer.incomingTransfers.keys()], [incoming.id.transferId])
    assert.deepEqual([...peer.outgoingTransfers.keys()], [active.transferId])
    t.mock.timers.tick(TRANSFER_IDLE_MS / 2 + 1)
    assert.equal(peer.incomingTransfers.size, 0)
    assert.equal(peer.outgoingTransfers.size, 0)
    await peer.closeAll()
  })

  await t.test('disconnected ACP sessions expire independently and fresh frames still replay once', async t => {
    t.mock.timers.enable({apis:['Date', 'setInterval'], now:1700000000000})
    const gateway = new AcpRemoteGateway({enabled:true, backends:[]}, logger)
    const publish = (sessionId:string, text:string) => gateway.publishToSession(sessionId, {
      method:'session/update', params:{sessionId, update:{sessionUpdate:'agent_message_chunk', text}},
    })
    await publish('gone', 'old')
    await publish('mixed', 'old')
    t.mock.timers.tick(4 * 60_000)
    assert.equal(gateway.recentFrames.size, 2)
    await publish('mixed', 'fresh')
    t.mock.timers.tick(2 * 60_000)
    assert.deepEqual([...gateway.recentFrames.keys()], ['mixed'])
    assert.equal(gateway.recentFrames.get('mixed').length, 1)
    const seen: string[] = []
    gateway.peers.set('reader', {
      async publishInbound(_:string, frame:{params:{update:{text:string}}}) { seen.push(frame.params.update.text) },
      async closeAll() {},
    })
    await gateway.replayBufferedFrames('reader', 'mixed')
    await gateway.replayBufferedFrames('reader', 'mixed')
    assert.deepEqual(seen, ['fresh'])
    t.mock.timers.tick(60_000)
    await publish('another', 'new')
    t.mock.timers.tick(6 * 60_000)
    assert.equal(gateway.recentFrames.size, 0)
    await publish('closing', 'new')
    await gateway.close()
    await publish('closing', 'too late')
    assert.equal(gateway.recentFrames.size, 0)
  })
})
