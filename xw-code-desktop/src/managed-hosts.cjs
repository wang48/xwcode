// Settings needs host inventory, never the device's pairing or identity credentials.
function publicHost(host) {
  return {
    deviceId: host.deviceId,
    name: host.name || host.deviceId,
    platform: host.platform || 'unknown',
    online: host.online === true,
    ...(['connecting', 'connected', 'disconnected', 'error'].includes(host.connection) && { connection: host.connection }),
    ...(Number.isFinite(host.lastSeenAt) && host.lastSeenAt > 0 && { lastSeenAt: host.lastSeenAt }),
    ...(host.harnessVersion && { harnessVersion: host.harnessVersion }),
    ...(host.clientVersion && { clientVersion: host.clientVersion }),
  }
}

// The device token permits reading the directory. Removal needs a fresh owner
// login to the selected Relay. Keep that authority out of the workspace.
async function removeOfflineHost(base, account, password, deviceId, assertCurrent) {
  const request = (route, init) => fetch(new URL(route, base), {
    ...init, redirect: 'error', signal: AbortSignal.timeout(10000),
  }).catch(() => { throw new Error('无法确认服务器的响应，请刷新列表后重试。') })
  const login = await request('/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: account, password }),
  })
  if (login.status === 401) throw new Error('账号或密码不正确，请重新输入。')
  if (login.status === 429) throw new Error('登录请求过于频繁，请稍后重试。')
  if (!login.ok) throw new Error('无法验证当前服务器的账号。')
  const owner = await login.json()
  if (!owner.token || owner.account !== account) throw new Error('服务器账号已变化，请刷新主机列表。')
  const headers = { authorization: 'Bearer ' + owner.token }
  try {
    assertCurrent()
    const response = await request('/api/v1/account/hosts/' + encodeURIComponent(deviceId), { method: 'DELETE', headers })
    const body = await response.json().catch(() => null)
    if (response.status === 409 && body?.error?.code === 'HOST_ONLINE') throw new Error('这台主机已上线。请先在主机上停止会话服务，再移除。')
    if (response.status === 404 || response.status === 405) throw new Error('当前服务器版本不支持移除主机，请先更新服务器。')
    if (!response.ok || body?.status !== 'removed') throw new Error('服务器未确认移除主机，请刷新列表后重试。')
  } finally {
    await request('/api/v1/auth/logout', { method: 'POST', headers }).catch(() => {})
  }
}

module.exports = { publicHost, removeOfflineHost }
