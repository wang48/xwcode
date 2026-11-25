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
import type { EventPayload } from '@dsh-remote/protocol'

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

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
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
    const chunks: Uint8Array[] = []
    for (let index = 0; index < transfer.totalChunks; index += 1) {
      frameTransferStats.reads += 1
      const result = await (core.rpc as unknown as (
        method: string,
        params: unknown,
      ) => Promise<unknown>)('harness.remote.transfer.read', { transferId: transfer.transferId, index })
      if (!isRecord(result) || typeof result.data !== 'string' || result.index !== index) {
        throw new Error('The Host returned an invalid Harness Remote transfer chunk.')
      }
      chunks.push(decodeBase64(result.data))
    }
    const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
    if (total !== transfer.totalBytes) throw new Error('The Host returned an incomplete Harness Remote transfer.')
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  }

  let tail: Promise<void> = Promise.resolve()
  const enqueue = (task: () => void | Promise<void>): void => {
    tail = tail.then(task).catch(error => {
      console.warn('[remote] frame transfer failed', error)
    })
  }

  // A chunked marker is broadcast to every `onEvent` subscriber of the core
  // (each RemoteGateway stream subscribes). The Host allows each transfer to be
  // read exactly once, so all subscribers must share one reassembly. Completed
  // reassemblies are cached briefly: a slower subscriber may process the marker
  // after the chunks were already consumed.
  const inflight = new Map<string, Promise<unknown>>()
  const completed = new Map<string, { frame: unknown; at: number }>()
  const pruneCompleted = (): void => {
    const cutoff = Date.now() - 120_000
    for (const [id, entry] of completed) if (entry.at < cutoff) completed.delete(id)
  }
  const reassemble = (transfer: ChunkedTransfer): Promise<unknown> => {
    const cached = completed.get(transfer.transferId)
    if (cached !== undefined) return Promise.resolve(cached.frame)
    let pending = inflight.get(transfer.transferId)
    if (pending === undefined) {
      pending = readFrame(transfer)
        .then(frame => {
          frameTransferStats.reassembled += 1
          pruneCompleted()
          completed.set(transfer.transferId, { frame, at: Date.now() })
          while (completed.size > 16) completed.delete(completed.keys().next().value as string)
          return frame
        })
        .catch(error => {
          frameTransferStats.failed += 1
          if (frameTransferStats.errors.length < 10) {
            frameTransferStats.errors.push(`${transfer.transferId.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`)
          }
          throw error
        })
        .finally(() => inflight.delete(transfer.transferId))
      inflight.set(transfer.transferId, pending)
    }
    return pending
  }

  return new Proxy(core, {
    get(target, property) {
      if (property === 'onEvent') {
        return (handler: (event: EventPayload) => void): (() => void) =>
          target.onEvent((event: EventPayload) => {
            const transfer = event.event === 'harness.remote.frame' && isRecord(event.data) ? event.data.transfer : undefined
            if (isChunkedTransfer(transfer)) {
              frameTransferStats.deliveries += 1
              enqueue(async () => {
                // Shared promise: only the first subscriber reads the chunks;
                // the others wait for the same reassembled frame.
                const frame = await reassemble(transfer)
                handler({ ...event, data: frame })
              })
              return
            }
            enqueue(() => handler(event))
          })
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
