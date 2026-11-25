import { SECURE_FRAGMENT_CHUNK_BYTES } from '@dsh-remote/protocol'

type RelaySocket = { readonly readyState: number; readonly bufferedAmount?: number }

// The gateway counts base64 envelopes from *all* tunnels on a socket in a
// one-second window (16 MiB). Local socket buffers can drain far faster.
const BYTES_PER_MS = 10 * 1024 * 1024 / 1000
const BURST_BYTES = 2 * 1024 * 1024
const budgets = new WeakMap<RelaySocket, { available: number; updated: number }>()

/** Called from serialized encrypted sends. Heartbeats use the control path directly. */
export async function waitForRelayCapacity(socket: RelaySocket, ciphertextBytes = SECURE_FRAGMENT_CHUNK_BYTES + 64): Promise<void> {
  // Include base64 expansion and the JSON envelope. Charging at least 32 KiB
  // per frame also leaves room under the gateway's default 512 frames/second.
  const cost = Math.max(32 * 1024, 4 * Math.ceil(ciphertextBytes / 3) + 512)
  if (!Number.isFinite(cost) || cost > BURST_BYTES) throw new Error('Relay frame exceeds the send budget')
  let congestedSince: number | undefined
  for (;;) {
    if (socket.readyState !== 1) throw new Error('Relay transport closed')
    const now = performance.now()
    if ((socket.bufferedAmount ?? 0) > 512 * 1024) {
      congestedSince ??= now
      if (now - congestedSince > 10_000) throw new Error('Relay consumer is too slow or disconnected')
      await new Promise<void>(resolve => setTimeout(resolve, 10))
      continue
    }
    congestedSince = undefined
    const budget = budgets.get(socket) ?? { available: BURST_BYTES, updated: now }
    budget.available = Math.min(BURST_BYTES, budget.available + (now - budget.updated) * BYTES_PER_MS)
    budget.updated = now
    budgets.set(socket, budget)
    if (budget.available >= cost) {
      budget.available -= cost
      return
    }
    const delay = Math.ceil((cost - budget.available) / BYTES_PER_MS)
    await new Promise<void>(resolve => setTimeout(resolve, delay))
  }
}
