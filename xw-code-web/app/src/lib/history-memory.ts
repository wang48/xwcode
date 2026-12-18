// Both transcript caches hold shallow, JSON-compatible rows. Stop counting
// once an entry exceeds the entire budget, without serializing its payload.
export const warmHistoryBytes = 1024 * 1024

export function historyBytes(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * 2
  if (!value || typeof value !== 'object') return 8
  let bytes = 64
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    bytes += 16 + historyBytes(child)
    if (bytes > warmHistoryBytes) break
  }
  return bytes
}

// Newest entries win. The active transport snapshot is also the baseline
// for polling, so keep it until the reader switches sessions.
export function trimHistory<T extends { bytes?: number }>(entries: Map<string, T>, count: number, active?: string) {
  let remaining = warmHistoryBytes
  if (active !== undefined && entries.has(active)) count--
  for (const [key, entry] of [...entries].reverse()) {
    if (key === active) continue
    const bytes = entry.bytes ?? 0
    if (count <= 0 || bytes > remaining) entries.delete(key)
    else {
      remaining -= bytes
      count--
    }
  }
}

// Polls often return the same catalog or transcript, including base64 attachments.
// Compare fields in place instead of allocating two full JSON strings.
export function sameSnapshot(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, i) => sameSnapshot(item, b[i]))
  if (Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.hasOwn(b, key) && sameSnapshot((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}
