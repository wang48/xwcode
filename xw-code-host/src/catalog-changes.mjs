import { watch } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { observeDshCatalogTitles } from './dsh-catalog-titles.mjs'

const sessionChanges = new Set(['session/title', 'turn/start', 'turn/end', 'user/message', 'assistant/message', 'approval/asked', 'approval/decided'])

// An invalidation carries only the backend. Each peer rereads its authorized
// catalog. Coalesce journal writes without postponing delivery on a busy Host.
export function observeCatalogChanges({ codexEnabled, gateway, notify,
  codexHome = process.env.CODEX_HOME || join(homedir(), '.codex'),
  dshHome = process.env.DSH_HOME || join(homedir(), '.dsh'), delay = 200 }) {
  const pending = new Map()
  function changed(backend) {
    if (pending.has(backend)) return
    const timer = setTimeout(() => {
      pending.delete(backend)
      notify(backend)
    }, delay)
    timer.unref()
    pending.set(backend, timer)
  }
  let watcher
  if (codexEnabled) {
    try {
      watcher = watch(codexHome, { persistent: false }, (_kind, file) => {
        if (file && /^(?:(?:state_\d+|thread_history_\d+)\.sqlite(?:-wal)?|session_index\.jsonl)$/.test(file)) changed('codex')
      })
      watcher.on('error', () => watcher.close())
    } catch { /* Periodic catalog reads also cover missing and remote filesystems. */ }
  }
  const unsubscribe = gateway?.onSessionEvent?.((session, event) => {
    if (session?.id && session.header?.origin !== 'subagent' && sessionChanges.has(event?.type)) changed('harness')
  })
  const stopDshTitles = gateway?.externalTitles && observeDshCatalogTitles(
    join(dshHome, 'storages', 'session_projcache', 'sessions'), gateway.externalTitles, () => changed('harness'))
  return () => {
    unsubscribe?.()
    stopDshTitles?.()
    watcher?.close()
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
  }
}
