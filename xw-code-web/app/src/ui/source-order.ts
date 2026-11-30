import { useMemo, useSyncExternalStore } from 'react'
import type { AgentBackend } from '../lib/types.js'
import { BACKEND_ORDER } from './backend.js'

const storageKey = 'xw.sidebar.sourceOrder'
let unsavedOrder: string | undefined

function storedOrder(): string | null {
  if (unsavedOrder !== undefined) return unsavedOrder
  try { return localStorage.getItem(storageKey) } catch { return null }
}

function parseOrder(raw: string | null): AgentBackend[] {
  let saved: unknown
  try { saved = raw && JSON.parse(raw) } catch { /* Use the default order. */ }
  const order = new Set<AgentBackend>()
  if (Array.isArray(saved)) {
    for (const source of saved) {
      if (BACKEND_ORDER.includes(source)) order.add(source)
    }
  }
  for (const source of BACKEND_ORDER) order.add(source)
  return [...order]
}

function subscribe(onChange: () => void) {
  function onStorage(event: StorageEvent) {
    if ((event.key === storageKey || event.key === null) && event.storageArea === localStorage) {
      unsavedOrder = undefined
      onChange()
    }
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener(storageKey, onChange)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(storageKey, onChange)
  }
}

function moveSource(source: AgentBackend, target: AgentBackend, visibleSources: readonly AgentBackend[]) {
  const order = parseOrder(storedOrder())
  const visible = order.filter(backend => visibleSources.includes(backend))
  const from = visible.indexOf(source)
  const to = visible.indexOf(target)
  if (from < 0 || to < 0 || from === to) return
  visible.splice(from, 1)
  visible.splice(to, 0, source)

  // Replace only the visible slots. Filtering a host or search shouldn't
  // change the user's placement of the other sources.
  let index = 0
  const next = order.map(backend => visibleSources.includes(backend) ? visible[index++]! : backend)
  const raw = JSON.stringify(next)
  try {
    localStorage.setItem(storageKey, raw)
    unsavedOrder = undefined
  } catch {
    unsavedOrder = raw
  }
  window.dispatchEvent(new Event(storageKey))
}

export function useSourceOrder() {
  const raw = useSyncExternalStore(subscribe, storedOrder)
  const sourceOrder = useMemo(() => parseOrder(raw), [raw])
  return { sourceOrder, moveSource }
}
