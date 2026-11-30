const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { createInterface } = require('node:readline')

const LIMIT = 100
const QUIET_LEVELS = { warn: new Set(['warn', 'error']), error: new Set(['error']), silent: new Set() }

// The Relay's account endpoint returns all roles and identity keys. Only this
// projection belongs in the local manager, including while the Relay is stopped.
function projectClients(devices) {
  return devices.filter(d => d.role === 'client').map(d => ({
    deviceId: d.deviceId, name: d.name || d.deviceId, platform: d.platform,
    online: d.online === true, lastSeenAt: d.lastSeenAt || 0,
  }))
}

class ClientConnections {
  constructor(directory, account, reportError) {
    this.directory = directory
    this.account = account
    this.reportError = reportError
    const accountId = createHash('sha256').update(account).digest('hex').slice(0, 24)
    this.file = path.join(directory, 'client-connections-' + accountId + '.json')
    this.events = []
    this.timer = null
    this.labels = new Map()
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (Array.isArray(saved)) this.events = saved.filter(e => typeof e?.deviceId === 'string' &&
        Number.isFinite(e.at) && ['connected', 'disconnected'].includes(e.kind)).slice(0, LIMIT)
    } catch (error) {
      if (error.code !== 'ENOENT') reportError(error)
    }
  }

  record(deviceId, at, kind) {
    this.events.unshift({ deviceId, at, kind })
    if (this.events.length > LIMIT) this.events.pop()
    // Coalesce bursts from reconnecting devices into one small atomic write.
    this.timer ??= setTimeout(() => this.flush(), 150)
  }

  flush() {
    if (this.timer === null) return
    clearTimeout(this.timer)
    this.timer = null
    try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.events), { mode: 0o600 })
      fs.renameSync(this.file + '.tmp', this.file)
    } catch (error) {
      this.reportError(error)
    }
  }

  observe(child, level, writeLine) {
    const active = new Set()
    const readLine = line => {
      let entry
      if (line.startsWith('{')) {
        try { entry = JSON.parse(line) } catch { /* unstructured child output */ }
      }
      if (!entry?.level || !Object.hasOwn(QUIET_LEVELS, level) || QUIET_LEVELS[level].has(entry.level)) writeLine(line)
      if (entry?.scope !== 'server:gateway') return
      const at = Date.parse(entry.ts)
      if (!Number.isFinite(at)) return
      const meta = entry.meta
      if (entry.event === 'ws_hello_authenticated' && meta?.role === 'client' && typeof meta.deviceId === 'string') {
        active.add(meta.deviceId)
        this.record(meta.deviceId, at, 'connected')
      }
      // The Relay emits this event for the authoritative peer. An old socket's
      // later ws_connection_closed can describe a device that already reconnected.
      if (entry.event === 'ws_peer_disconnected' && active.delete(meta?.peerId)) {
        this.record(meta.peerId, at, 'disconnected')
      }
    }
    for (const input of [child.stdout, child.stderr]) createInterface({ input }).on('line', readLine)
    child.once('close', () => {
      for (const id of active) this.record(id, Date.now(), 'disconnected')
      this.flush()
    })
  }

  async savedDevices() {
    try {
      const saved = JSON.parse(await fs.promises.readFile(path.join(this.directory, 'state.json'), 'utf8'))
      if (saved.account === this.account) return Object.values(saved.devices)
        .map(d => ({ ...d.descriptor, lastSeenAt: d.lastSeenAt }))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return []
  }

  async snapshot(readDevices) {
    const clients = projectClients(readDevices ? await readDevices() : await this.savedDevices())
    const byId = new Map(clients.map(client => [client.deviceId, client]))
    const events = this.events.slice()
    // Logout revokes the device so it disappears from the live endpoint.
    // Its last display name still exists in the account's local Relay store.
    if (readDevices && events.some(e => !byId.has(e.deviceId) && !this.labels.has(e.deviceId))) {
      for (const client of projectClients(await this.savedDevices())) this.labels.set(client.deviceId, client)
      for (const { deviceId } of events) if (!this.labels.has(deviceId)) this.labels.set(deviceId, null)
    }
    for (const client of clients) this.labels.set(client.deviceId, client)
    // Existing profiles and quieter Relay log levels still have the time of
    // each device's last authenticated hello in the Relay's persistent store.
    const recorded = new Set(events.filter(e => e.kind === 'connected' && e.at >= (byId.get(e.deviceId)?.lastSeenAt ?? 0)).map(e => e.deviceId))
    for (const client of clients) {
      if (client.lastSeenAt > 0 && !recorded.has(client.deviceId)) {
        events.push({ deviceId: client.deviceId, at: client.lastSeenAt, kind: 'connected' })
      }
    }
    const history = events.sort((a, b) => b.at - a.at).slice(0, LIMIT).map(({ deviceId, at, kind }) => {
      const { name, platform } = this.labels.get(deviceId) ?? { name: '客户端 ' + deviceId.slice(-8), platform: '' }
      return { deviceId, name, platform, at, kind }
    })
    return { online: clients.filter(d => d.online).sort((a, b) => b.lastSeenAt - a.lastSeenAt), history }
  }
}

// Each embedded Relay has a fresh account-session store. Reuse one manager
// session across polls, including concurrent calls, only for this Relay process.
function accountDevicesReader(port, credentials) {
  const base = 'http://127.0.0.1:' + port
  let session
  async function request(route, options) {
    return fetch(base + route, { ...options, redirect: 'error', signal: AbortSignal.timeout(4000) })
  }
  async function login() {
    const response = await request('/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: credentials.account, password: credentials.password }),
    })
    if (!response.ok) throw new Error('无法验证本机服务账号')
    const { token } = await response.json()
    if (!token) throw new Error('本机服务未返回登录凭据')
    return token
  }
  return async function readDevices() {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = session ??= login()
      let token
      try { token = await current } catch (error) {
        if (session === current) session = undefined
        throw error
      }
      const response = await request('/api/v1/account/devices', { headers: { authorization: 'Bearer ' + token } })
      if (response.ok) return (await response.json()).items
      if (response.status !== 401) break
      if (session === current) session = undefined
    }
    throw new Error('无法读取本机服务的客户端列表')
  }
}

function relayAuditLevel(level) {
  return Object.hasOwn(QUIET_LEVELS, level) ? 'info' : level
}

module.exports = { ClientConnections, accountDevicesReader, relayAuditLevel }
