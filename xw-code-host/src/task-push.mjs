import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

// Keep notifications independent of the foreground peer's stream and lifetime.
// Only opaque public session/turn identifiers and the event kind leave the Host.
export function createTaskPushReporter(api, getDeviceId) {
  const pending = new Map()
  let unsupportedUntil = 0

  return function report(backend, id, kind, occurrence, eligible = () => true) {
    const deviceId = getDeviceId()
    if (!deviceId || !id || !occurrence || unsupportedUntil > Date.now()) return
    const sessionId = backend === 'dsh' ? id : backend + ':' + id
    const eventId = createHash('sha256').update(JSON.stringify([backend, id, kind, occurrence])).digest('hex')
    const key = deviceId + ':' + eventId
    if (pending.has(key)) return pending.get(key)

    async function deliver() {
      if (getDeviceId() !== deviceId) return
      const credentials = await api.authenticate()
      if (credentials.deviceId !== deviceId) return
      const request = (path, init) => api.publicRequest('/api/v1/push/' + path,
        { ...init, redirect: 'error' }, credentials.accessToken)
      let status
      try {
        status = await request('status')
      } catch (error) {
        if (error.status === 404 || error.status === 405) unsupportedUntil = Date.now() + 300_000
        throw error
      }
      if (status?.enabled !== true || !(await eligible()) || getDeviceId() !== deviceId) return
      await request('events', { method: 'POST', body: JSON.stringify({ backend, sessionId, kind, eventId }) })
    }
    async function run() {
      // Skip approvals already answered automatically or on another screen.
      if (kind === 'approval') await delay(800, undefined, { ref: false })
      try {
        await deliver()
      } catch (error) {
        if (!error.retryable || unsupportedUntil > Date.now()) return
        await delay(1500, undefined, { ref: false })
        await deliver()
      }
    }
    const job = run().catch(() => {
      // An unreachable push service must never interrupt the Agent or its stream.
    }).finally(() => pending.delete(key))
    pending.set(key, job)
    return job
  }
}

// Observe the Harness session log passively. Opening its $events waterfall here
// would create another decision-maker for the very approvals we want to observe.
export function harnessTaskListener(report) {
  const approvals = new WeakMap()
  return (session, event) => {
    if (!session?.id || session.header?.origin === 'subagent') return
    const data = event.data
    if (event.type === 'turn/end' && data?.reason?.kind === 'completed' && Number.isSafeInteger(event.seq)) {
      report('dsh', session.id, 'completed', String(event.seq))
    } else if (event.type === 'approval/asked' && typeof data?.id === 'string') {
      let open = approvals.get(session)
      if (!open) {
        open = new Set()
        approvals.set(session, open)
      }
      open.add(data.id)
      const requestId = data.id
      report('dsh', session.id, 'approval', requestId, () => open.has(requestId))
    } else if (event.type === 'approval/decided') {
      approvals.get(session)?.delete(data?.id)
    }
  }
}
