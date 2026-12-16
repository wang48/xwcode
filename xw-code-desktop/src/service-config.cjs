const fs = require('node:fs')
const path = require('node:path')

// Keep both public file names for existing installations and management tools.
// Removing the rollback file is the commit point. Recovery can itself be
// interrupted, so it must be safe to repeat before either file is read.
function serviceConfig(directory, io = fs) {
  const network = path.join(directory, 'network.json')
  const credentials = path.join(directory, 'credentials.json')
  const rollback = path.join(directory, 'service-config.rollback')

  function read(file) {
    try { return io.readFileSync(file, 'utf8') }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }

  function replace(file, data) {
    if (data === null) return io.rmSync(file, { force: true })
    io.writeFileSync(file + '.tmp', data, { mode: 0o600, flush: true })
    io.renameSync(file + '.tmp', file)
  }

  function recover() {
    const record = read(rollback)
    if (record !== null) {
      const old = JSON.parse(record)
      if (![old.network, old.credentials].every(value => value === null || typeof value === 'string')) {
        throw new Error('本机服务配置恢复记录已损坏，请检查数据目录。')
      }
      replace(credentials, old.credentials)
      replace(network, old.network)
      io.unlinkSync(rollback)
    }
    for (const file of [rollback, credentials, network]) io.rmSync(file + '.tmp', { force: true })
  }

  function save(nextNetwork, nextCredentials) {
    // Never overwrite a recovery record if the previous rollback failed.
    recover()
    replace(rollback, JSON.stringify({ network: read(network), credentials: read(credentials) }))
    try {
      replace(credentials, JSON.stringify(nextCredentials))
      replace(network, JSON.stringify(nextNetwork))
      io.unlinkSync(rollback)
    } catch (error) {
      recover()
      throw error
    }
  }
  return { save, recover }
}

module.exports = { serviceConfig }
