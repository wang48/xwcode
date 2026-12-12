import { watch } from 'node:fs'
import { open, opendir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'

// Desktop DSH and the embedded Host have separate in-memory list projections.
// Observe the JSON storage driver's atomic, per-session checkpoints. Read only
// changed records; an unrelated checkpoint write must not trigger a catalog read.
export function observeDshCatalogTitles(directory, titles, notify, retryDelay = 1000) {
  const pending = new Set()
  let stopped = false
  let reading = false
  let watcher
  let retry
  let retryIn = retryDelay
  // The native domain seeds its in-memory table after process startup.
  const since = Date.now() - process.uptime() * 1000 - 1000

  async function drain() {
    if (reading) return
    reading = true
    try {
      while (pending.size && !stopped) {
        const id = pending.values().next().value
        pending.delete(id)
        let file
        let hint
        try {
          file = await open(join(directory, id + '.json'), 'r')
          const stat = await file.stat()
          if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
            const {version, record} = JSON.parse(await file.readFile('utf8'))
            const row = record?.rows?.title
            const identity = record?.identity
            // The installed DSH driver stores the v1 title projection as text.
            if (Number.isInteger(version) && version >= 3 && version <= 7 && row?.ver === 1 &&
                typeof row.val === 'string' && row.val.trim() && row.val.length <= 4096 &&
                Number.isSafeInteger(row.seq) && Number.isSafeInteger(identity?.createdAt) &&
                Number.isSafeInteger(identity?.formatVersion)) {
              hint = {title:row.val, seq:row.seq, identity}
            }
          }
        } catch { /* Missing, incompatible or half-written checkpoints are optional hints. */ }
        finally { await file?.close().catch(() => {}) }
        if (stopped) break
        const old = titles.get(id)
        if (hint) {
          titles.set(id, hint)
          if (old?.title !== hint.title || old.identity.createdAt !== hint.identity.createdAt) notify()
        } else if (titles.delete(id)) notify()
      }
    } finally { reading = false }
  }

  function queue(file) {
    const match = /^([a-zA-Z0-9_-]+)\.json$/.exec(file ?? '')
    if (!stopped && match) {
      pending.add(match[1])
      void drain()
    }
  }
  // Attach before the scan so no writes can fall between enumeration and watch.
  async function catchUp() {
    try {
      for await (const file of await opendir(directory)) {
        if (stopped) break
        if (file.isFile() && file.name.endsWith('.json') &&
            (await stat(join(directory, file.name)).catch(() => undefined))?.mtimeMs >= since) queue(file.name)
      }
    } catch { /* A directory replaced mid-scan will be observed again. */ }
  }
  function retryWatch() {
    watcher?.close()
    if (!stopped && !retry) {
      retry = setTimeout(() => { retry = undefined; attach() }, retryIn)
      retryIn = Math.min(retryIn * 2, 30000)
      retry.unref()
    }
  }
  function attach() {
    try {
      watcher = watch(directory, {persistent:false}, (event, file) => {
        if (event === 'rename' && file === basename(directory)) retryWatch()
        else queue(file)
      })
      retryIn = retryDelay
      watcher.once('error', retryWatch)
      watcher.once('close', retryWatch)
      void catchUp()
    } catch { retryWatch() } // The first native session creates this directory lazily.
  }
  attach()
  return () => { stopped = true; clearTimeout(retry); watcher?.close(); pending.clear(); titles.clear() }
}

const MAX_TITLE_READS = 4

function pendingTitle(row, titles) {
  const hint = titles.get(row?.sessionId)
  const projections = row?.projections
  if (!hint || projections?.kind === 'sequenced' || projections?.values?.title === hint.title ||
      (projections?.asOfSeq ?? -1) > hint.seq || row.cwd !== hint.identity.cwd) return
  return hint
}

export async function withDshCatalogTitles(result, gateway) {
  const rows = result?.value?.items
  if (!result?.ok || !Array.isArray(rows) || !gateway.externalTitles?.size) return result
  // Share a cursor over the native-authorized page, limiting concurrent stat calls.
  const pending = rows.entries()
  const headers = new Map()
  async function readHeaders() {
    for (const [index, row] of pending) {
      if (!pendingTitle(row, gateway.externalTitles)) continue
      try { headers.set(index, await gateway.sessionHeader(row.sessionId)) }
      catch { /* A missing log should not block the rest of the page. */ }
    }
  }
  await Promise.all(Array.from({length:Math.min(rows.length, MAX_TITLE_READS)}, readHeaders))
  if (!headers.size) return result
  const items = [...rows]
  for (const [index, header] of headers) {
    // Checkpoints may change during I/O and DSH reuses ids across log lifetimes.
    // Compare the latest hint against the persistence header before delivery.
    const row = rows[index]
    const hint = pendingTitle(row, gateway.externalTitles)
    if (!hint) continue
    const projections = row.projections
    const {identity} = hint
    if (!header || header.id !== row.sessionId || header.createdAt !== identity.createdAt ||
        header.cwd !== identity.cwd || header.version !== identity.formatVersion ||
        Boolean(header.isSeeded) !== Boolean(identity.isSeeded)) continue
    items[index] = {...row, projections:{kind:'cached', asOfSeq:projections?.asOfSeq ?? hint.seq,
      values:{...projections?.values, title:hint.title, xwTitleAsOfSeq:hint.seq}}}
  }
  return {...result, value:{...result.value, items}}
}
