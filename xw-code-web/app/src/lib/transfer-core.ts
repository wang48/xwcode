// Incoming "frame transfer" reassembly for oversized Harness Remote frames.
//
// When the Host supports `harness.remote.stream.transfer.v1`, a stream item that
// would exceed MAX_SECURE_MESSAGE_BYTES is published as a chunked-transfer
// marker (`data.transfer = { kind:'chunked', transferId, totalBytes, totalChunks }`)
// instead of an inline `value`. The browser client must read the chunks back
// through `harness.remote.transfer.read` (exactly once, in order), reassemble
// the JSON frame and hand it to the consumer.
//
// This wrapper is applied between `RemoteClientCore` and `HarnessAlphaClient`,
// so the vendored MIT sources stay pristine. It also opts stream-open calls into
// transfer frames for Hosts that advertise the capability.
import type { RemoteClientCore } from '@dsh-remote/client-core'
import { MAX_HARNESS_API_TRANSFER_BYTES, type EventPayload } from '@dsh-remote/protocol'

interface ChunkedTransfer {
  kind: 'chunked'
  transferId: string
  totalBytes: number
  totalChunks: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isChunkedTransfer(value: unknown): value is ChunkedTransfer {
  if (!isRecord(value)) return false
  return value.kind === 'chunked'
    && typeof value.transferId === 'string' && value.transferId.length > 0
    && typeof value.totalChunks === 'number' && Number.isSafeInteger(value.totalChunks) && value.totalChunks > 0
    && typeof value.totalBytes === 'number' && Number.isSafeInteger(value.totalBytes) && value.totalBytes > 0
}

/** Diagnostics for the oversized-frame path (also exposed on `window` for E2E). */
export const frameTransferStats = { reassembled: 0, failed: 0, deliveries: 0, reads: 0, instances: 0, errors: [] as string[] }
if (typeof globalThis !== 'undefined') {
  ;(globalThis as unknown as Record<string, unknown>).__DSH_FRAME_TRANSFER_STATS__ = frameTransferStats
}

/**
 * Wrap a core so oversized `harness.remote.frame` events are reassembled and
 * delivered in their original order (all events are serialized through a queue
 * while a transfer is pending).
 */
export function withFrameTransfers(core: RemoteClientCore): RemoteClientCore {
  frameTransferStats.instances += 1
  if (typeof globalThis !== 'undefined') {
    ;(globalThis as unknown as Record<string, unknown>).__DSH_FRAME_TRANSFERS_ENABLED__ = true
  }
  const readFrame = async (transfer: ChunkedTransfer): Promise<unknown> => {
    if (transfer.totalBytes > MAX_HARNESS_API_TRANSFER_BYTES || transfer.totalChunks > transfer.totalBytes) {
      throw new Error('The Host returned an invalid Harness Remote transfer size.')
    }
    // Assemble directly into one bounded buffer. A UTF-8 character can span
    // chunks, so decode the completed frame only once.
    const bytes = new Uint8Array(transfer.totalBytes)
    let offset = 0
    for (let index = 0; index < transfer.totalChunks; index += 1) {
      frameTransferStats.reads += 1
      const result = await (core.rpc as unknown as (
        method: string,
        params: unknown,
      ) => Promise<unknown>)('harness.remote.transfer.read', { transferId: transfer.transferId, index })
      if (!isRecord(result) || typeof result.data !== 'string' || result.index !== index) {
        throw new Error('The Host returned an invalid Harness Remote transfer chunk.')
      }
      const chunk = atob(result.data)
      if (!chunk.length || offset + chunk.length > bytes.length) {
        throw new Error('The Host returned an invalid Harness Remote transfer chunk size.')
      }
      for (let i = 0; i < chunk.length; i++) bytes[offset++] = chunk.charCodeAt(i)
    }
    if (offset !== bytes.length) throw new Error('The Host returned an incomplete Harness Remote transfer.')
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  }

  let tail: Promise<void> = Promise.resolve()
  const enqueue = (task: () => void | Promise<void>): void => {
    tail = tail.then(task).catch(error => {
      console.warn('[remote] frame transfer failed', error)
    })
  }

  // The core broadcasts synchronously to every stream, but each subscriber
  // runs later on the queue. Capture the shared read at receipt time so only
  // queued deliveries retain a completed frame, even if the core stays idle.
  type Delivery = { subscribers: Set<symbol>; frame?: Promise<unknown> }
  const pending = new Map<string, Delivery>()
  const consumed = new Set<string>()
  const reassemble = async (transfer: ChunkedTransfer): Promise<unknown> => {
    try {
      const frame = await readFrame(transfer)
      frameTransferStats.reassembled += 1
      return frame
    } catch (error) {
      frameTransferStats.failed += 1
      if (frameTransferStats.errors.length < 10) {
        frameTransferStats.errors.push(`${transfer.transferId.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`)
      }
      throw error
    } finally {
      // Host chunks are single-use, including after a partial read failure.
      pending.delete(transfer.transferId)
      consumed.add(transfer.transferId)
      if (consumed.size > 16) consumed.delete(consumed.values().next().value as string)
    }
  }

  return new Proxy(core, {
    get(target, property) {
      if (property === 'onEvent') {
        return (handler: (event: EventPayload) => void): (() => void) => {
          const subscriber = Symbol()
          return target.onEvent((event: EventPayload) => {
            const transfer = event.event === 'harness.remote.frame' && isRecord(event.data) ? event.data.transfer : undefined
            if (isChunkedTransfer(transfer)) {
              const id = transfer.transferId
              if (consumed.has(id)) return
              let delivery = pending.get(id)
              if (!delivery) {
                delivery = { subscribers: new Set() }
                pending.set(id, delivery)
              }
              if (delivery.subscribers.has(subscriber)) return
              delivery.subscribers.add(subscriber)
              frameTransferStats.deliveries += 1
              enqueue(async () => {
                const frame = await (delivery.frame ??= reassemble(transfer))
                handler({ ...event, data: frame })
              })
              return
            }
            enqueue(() => handler(event))
          })
        }
      }
      if (property === 'rpc') {
        return (method: string, params?: unknown, signal?: AbortSignal, options?: unknown): Promise<unknown> => {
          if (method === 'harness.remote.stream.open' && isRecord(params) && params.transferFrames === undefined) {
            return (target.rpc as unknown as (
              name: string,
              payload: unknown,
              abort?: AbortSignal,
              opts?: unknown,
            ) => Promise<unknown>).call(target, method, { ...params, transferFrames: true }, signal, options)
          }
          return (target.rpc as unknown as (
            name: string,
            payload?: unknown,
            abort?: AbortSignal,
            opts?: unknown,
          ) => Promise<unknown>).call(target, method, params, signal, options)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as RemoteClientCore
}

/** Capability names the client advertises so the Host may use transfer frames. */
export const FRAME_TRANSFER_CAPABILITIES = ['harness.remote.transfer.v1', 'harness.remote.stream.transfer.v1'] as const
