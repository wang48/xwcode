const fs = require('node:fs')
const path = require('node:path')
const { restoreWorkspace } = require('./server-endpoints.cjs')
const { validNetworkConfig } = require('./web-port.cjs')

// Never start a listener from a generated placeholder account, a missing
// network file, or a malformed private workspace that would bind to the LAN.
function validateService(credentials, network) {
  if (typeof credentials?.account !== 'string' || !credentials.account.trim() ||
      typeof credentials.password !== 'string' || credentials.password.length < 12) {
    throw new Error('本机登录信息缺失或无效，请先检查自建服务设置。')
  }
  if (!validNetworkConfig(network)) {
    throw new Error('本机服务地址缺失或无效，请检查自建服务设置。')
  }
}

function workspaceResume(directory, report) {
  const file = path.join(directory, 'resume.json')
  const backup = path.join(directory, 'resume.backup.json')
  const network = path.join(directory, 'network.json')

  function read(name) {
    try {
      const record = JSON.parse(fs.readFileSync(name, 'utf8'))
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('invalid record')
      return record
    } catch (error) {
      if (error.code === 'ENOENT') return
      report('Cannot read ' + path.basename(name) + ': ' + (error.code || 'invalid data'))
      return null
    }
  }

  function serviceNetwork(credentials) {
    const settings = read(network)
    validateService(credentials, settings)
    return settings
  }

  function load(credentials, paired) {
    const primary = read(file)
    const mirror = read(backup)
    // A partial preference rewrite must not discard an older explicit stop.
    const saved = primary && primary.running === undefined && typeof mirror?.running === 'boolean'
      ? { ...mirror, ...primary } : primary ?? mirror
    const state = restoreWorkspace(saved ?? {})
    if (saved?.theme === 'dark' || saved?.theme === 'light') state.theme = saved.theme
    if (saved?.autoDownload === true) state.autoDownload = true

    // Older profiles can predate the running preference. A configured pair
    // is written together only after a successful local setup. Bookmarks,
    // a remote pairing (including paused/locked), or credentials alone do
    // not authorize starting another service. Only loopback can be inferred.
    if (!paired && primary !== null && saved !== null && saved?.running === undefined &&
        (!saved || saved.destination === 'local' || (!saved.destination && !state.endpoints.length)) &&
        credentials?.configured === true) {
      try {
        state.running = !serviceNetwork(credentials).enabled
      } catch (error) { report('Skipping legacy workspace recovery: ' + error.message) }
    }
    if (state.running && state.destination === 'home' && !paired) state.destination = 'local'
    if (!state.running && state.destination === 'local') state.destination = 'home'
    // Migrate once and repair a missing copy, including old opt-outs.
    if (state.running || typeof saved?.running === 'boolean') {
      const data = JSON.stringify(state)
      try {
        if (!primary || primary.running === undefined) replace(file, data)
        if (JSON.stringify(mirror) !== data) replace(backup, data)
      } catch (error) { report('Could not repair workspace preferences: ' + error.message) }
    }
    return state
  }

  function replace(name, data) {
    fs.writeFileSync(name + '.tmp', data, { mode: 0o600, flush: true })
    fs.renameSync(name + '.tmp', name)
  }

  function save(state, requireBackup = false) {
    // The recovery copy must include the latest stop as well.
    const data = JSON.stringify(state)
    replace(file, data)
    try { replace(backup, data) }
    catch (error) {
      if (requireBackup) throw error
      report('Could not back up workspace preferences: ' + error.message)
    }
  }

  return { load, save, serviceNetwork }
}

module.exports = { workspaceResume }
