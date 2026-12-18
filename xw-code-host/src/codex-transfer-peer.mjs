import { AsyncLocalStorage } from 'node:async_hooks'
import { TRANSFER_IDLE_MS } from '@dsh-remote/protocol'
import { CodexPeerBridge } from '../vendor/ds-harness-remote/dist/codex/peer-bridge.js'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { transferHistoryTail } from './codex-history-tail.mjs'

// The upstream bridge removes the upload before awaiting callDomain, then
// allocates the response. Carry only a cancellation flag across that gap,
// independently for each concurrent call, never the request or response.
const committing = new AsyncLocalStorage()

export class CodexTransferPeer extends CodexPeerBridge {
  #pending = new Map()
  #previews = new WeakMap()
  #timer

  // Associate a small snapshot with this peer's transfer only. The async
  // context can outlive a commit, so never put the snapshot on its token.
  captureHistoryPreview(thread) {
    const token = committing.getStore()
    if (!token || token.cancelled) return
    const tail = transferHistoryTail(thread)
    if (tail) this.#previews.set(token, {threadId:thread.id, server:this.domain.appServer, tail})
  }

  transferringHistoryTail(threadId) {
    this.pruneTransfers()
    for (const transfer of this.outgoingTransfers.values()) {
      const preview = this.#previews.get(transfer)
      if (preview?.threadId === threadId && preview.server === this.domain.appServer) return preview.tail
    }
  }

  openTransfer(input) {
    if (this.#pending.has(input?.transferId)) throw new RpcError('REQUEST_CONFLICT', 'The Codex transfer is still committing.')
    const result = super.openTransfer(input)
    this.#scheduleExpiry()
    return result
  }

  async commitTransfer(input) {
    const id = input?.transferId
    if (this.#pending.has(id)) throw new RpcError('REQUEST_CONFLICT', 'The Codex transfer is still committing.')
    if (!this.incomingTransfers.has(id)) return super.commitTransfer(input)
    const token = {cancelled:false}
    this.#pending.set(id, token)
    try {
      const result = await committing.run(token, () => super.commitTransfer(input))
      // A close may also race the final microtask that publishes the descriptor.
      if (token.cancelled) {
        this.outgoingTransfers.delete(id)
        throw new RpcError('TRANSFER_NOT_FOUND', 'The Codex transfer has closed.')
      }
      const transfer = this.outgoingTransfers.get(id)
      const preview = this.#previews.get(token)
      if (transfer && preview) this.#previews.set(transfer, preview)
      return result
    } finally {
      this.#previews.delete(token)
      this.#pending.delete(id)
      this.#scheduleExpiry()
    }
  }

  async callDomain(input, logFailure) {
    const token = logFailure === false ? committing.getStore() : undefined
    const result = await super.callDomain(input, logFailure)
    // A timed-out caller cannot consume this result. Skip serialization of
    // the entire thread, but never cancel or retry the native operation.
    if (token?.cancelled) throw new RpcError('TRANSFER_NOT_FOUND', 'The Codex transfer has closed.')
    return result
  }

  readTransfer(input) {
    const result = super.readTransfer(input)
    const transfer = this.outgoingTransfers.get(result.transferId)
    // The pinned protocol requires strictly sequential, single-use reads.
    // Retain the descriptor for the close acknowledgement, not a second copy
    // of the whole history while the client is decoding the last chunk.
    if (transfer && transfer.nextIndex === transfer.totalChunks) {
      transfer.bytes = new Uint8Array()
      this.#previews.delete(transfer)
    }
    return result
  }

  closeTransfer(input) {
    const result = super.closeTransfer(input)
    const pending = this.#pending.get(result.transferId)
    if (pending && !pending.cancelled) {
      pending.cancelled = true
      result.closed = true
    }
    this.#scheduleExpiry()
    return result
  }

  #scheduleExpiry() {
    if (this.closed || (!this.incomingTransfers.size && !this.outgoingTransfers.size)) {
      clearTimeout(this.#timer)
      this.#timer = undefined
      return
    }
    if (this.#timer) return
    // The pinned bridge prunes on the next RPC only. Wake once at the oldest
    // deadline, rechecking touchedAt so active chunk reads and uploads survive.
    const now = Date.now()
    let oldest = now
    for (const table of [this.incomingTransfers, this.outgoingTransfers]) {
      for (const {touchedAt} of table.values()) {
        if (Number.isFinite(touchedAt)) oldest = Math.min(oldest, touchedAt)
      }
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.pruneTransfers()
      this.#scheduleExpiry()
    }, Math.max(1, oldest + TRANSFER_IDLE_MS + 1 - now))
    this.#timer.unref?.()
  }

  #cancelTransfers() {
    for (const token of this.#pending.values()) token.cancelled = true
    clearTimeout(this.#timer)
    this.#timer = undefined
  }

  failStreams(reason) {
    this.#cancelTransfers()
    return super.failStreams(reason)
  }

  closeAll() {
    this.#cancelTransfers()
    return super.closeAll()
  }
}
