// Pick an existing owner before considering a new private workspace. A paused
// pairing still owns the Host. Opening a workspace must never resume sharing.
function computerRoute({ publication, sharingError, ready, network }) {
  if (sharingError) return 'locked'
  if (publication) return publication.enabled ? 'paired' : 'paused'
  if (ready) return 'running'
  return network.enabled ? 'network' : 'private'
}

function privateWorkspace(network) {
  return network.enabled === false && network.privateWorkspace === true
}

// This intent lives for one navigation only. Never put account names, device
// IDs or login tokens in a link, and never select a namesake on a new account.
function workspaceSelection() {
  let pending
  return {
    set(next) { pending = next },
    take(url, account) {
      const request = pending
      pending = undefined
      if (!request) return
      // null distinguishes a rejected intent from normal session restore.
      return request.url === url && request.account === account ? request.deviceId : null
    },
  }
}

module.exports = { computerRoute, privateWorkspace, workspaceSelection }
