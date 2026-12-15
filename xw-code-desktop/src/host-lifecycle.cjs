// A retry owns both stopping the previous Host and launching its replacement.
// An old server's pending attempt must never start or clear a newer server's Host.
function createHostStarter({ currentServer, stop, launch, onError }) {
  const attempts = new WeakMap()
  return function start(options) {
    const owner = currentServer()
    if (!owner) return Promise.resolve({ ok: false, reason: 'server stopped' })
    if (attempts.has(owner)) return attempts.get(owner)
    const attempt = (async () => {
      await stop()
      if (owner !== currentServer()) return { ok: false, reason: 'server stopped' }
      return launch(options)
    })().catch(error => {
      if (owner === currentServer()) onError(error)
      return { error: error.message }
    }).finally(() => attempts.delete(owner))
    attempts.set(owner, attempt)
    return attempt
  }
}

function hostHealthPatch(state, data) {
  const patch = {
    hostHealth: data,
    hostOnline: data.status !== 'error' && data.online === true,
    hostBackends: Array.isArray(data.backends) ? data.backends : state.hostBackends,
  }
  if (data.status === 'error') {
    patch.hostStatus = 'error'
    patch.lastError = 'host: ' + (data.error ?? 'error')
  } else if (data.status === 'ready' && state.hostStatus === 'error') {
    patch.hostStatus = 'ready'
    if (state.lastError.startsWith('host: ')) patch.lastError = ''
  }
  return patch
}

module.exports = { createHostStarter, hostHealthPatch }
