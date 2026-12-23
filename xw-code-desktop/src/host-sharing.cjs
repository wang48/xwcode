const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { EventEmitter } = require('node:events')
const { sharingOrigin } = require('./server-endpoints.cjs')

function scope(endpoint, account) {
  if (!endpoint || sharingOrigin(endpoint) !== endpoint || typeof account !== 'string' || !account.trim() ||
      account.length > 254 || /[\x00-\x1f\x7f]/.test(account)) throw new Error('请确认目标服务地址和账号。')
  return crypto.createHash('sha256').update(JSON.stringify([endpoint, account])).digest('hex')
}

// Protect both the selected endpoint and the per-enrollment key with the OS
// keystore. Never interpret an unreadable binding as permission to publish.
function sharingStore(root, safeStorage) {
  const file = path.join(root, 'host-sharing.bin')
  const paused = file + '.paused'
  function check() {
    if (!safeStorage?.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('系统安全存储不可用，无法开启远程访问。')
    }
  }
  function binding(record) {
    const { endpoint, account, id, key, deviceId, enabled } = record
    if (typeof enabled !== 'boolean' || !/^[a-f0-9-]{36}$/.test(id) || typeof key !== 'string' || Buffer.from(key, 'base64').length !== 32) {
      throw new Error('本机共享配置无效。')
    }
    return Object.assign(new EventEmitter(), { endpoint, account, id, key, deviceId, enabled,
      dataDir: path.join(root, 'published-hosts', scope(endpoint, account), id) })
  }
  return {
    create(endpoint, account) {
      check()
      return binding({ endpoint, account, id: crypto.randomUUID(), key: crypto.randomBytes(32).toString('base64'), enabled: false })
    },
    load() {
      const active = fs.existsSync(file)
      if (!active && !fs.existsSync(paused)) return null
      check()
      const record = binding(JSON.parse(safeStorage.decryptString(fs.readFileSync(active ? file : paused))))
      if (!active) record.enabled = false
      return record
    },
    // Stopping must work even if the keychain has become locked. The paused
    // filename is an opt-out independent of the sealed record's original flag.
    pause() {
      if (fs.existsSync(file)) fs.renameSync(file, paused)
    },
    discardEnrollment(record) {
      // Only a freshly allocated UUID directory, never a supplied project path.
      const target = binding(record)
      if (!target.enabled && target.dataDir === record.dataDir) fs.rmSync(target.dataDir, { recursive: true, force: true })
    },
    save({ endpoint, account, id, key, deviceId, enabled }) {
      check()
      const sealed = safeStorage.encryptString(JSON.stringify({ endpoint, account, id, key, deviceId, enabled }))
      const temp = file + '.' + crypto.randomUUID()
      fs.writeFileSync(temp, sealed, { flag: 'wx', mode: 0o600 })
      try { fs.renameSync(temp, file) } catch (error) {
        fs.rmSync(temp, { force: true })
        throw error
      }
      // The active binding is authoritative after rename. A failed update
      // must leave the last stopped pairing available for a retry.
      try { fs.rmSync(paused, { force: true }) } catch { /* clear() removes both */ }
    },
    clear() {
      fs.rmSync(file, { force: true })
      fs.rmSync(paused, { force: true })
    },
  }
}

function publishedEnv(target) {
  return {
    XW_DESKTOP_HOST: '1', DSH_SERVER_URL: target.endpoint, DSH_HOST_DATA_DIR: target.dataDir,
    DSH_SERVER_ACCOUNT: '', DSH_SERVER_PASSWORD: '',
    DSH_SERVER_TURN_SECRET: '', DSH_SERVER_TURN_PASSWORD: '',
  }
}

function attachUnlock(child, target, operation = 'run', accessToken) {
  function receive(message) {
    if (message?.type !== 'xw-host-locked') return
    child.off('message', receive)
    if (child.connected) child.send({ type: 'xw-host-unlock', operation, endpoint: target.endpoint,
      account: target.account, key: target.key, deviceId: target.deviceId, accessToken }, error => {
      if (error) child.kill()
    })
  }
  child.on('message', receive)
}

// No Agent is loaded during enrollment. Only a success flag and public id
// leave this child; its vault is the transaction boundary for later refreshes.
function authorizeHost(entry, target, operation, accessToken) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      env: { ...Object.fromEntries(['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'NODE_EXTRA_CA_CERTS', 'LANG']
        .filter(key => process.env[key]).map(key => [key, process.env[key]])),
        ...publishedEnv(target), ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    let result
    attachUnlock(child, target, operation, accessToken)
    const timer = setTimeout(() => child.kill(), 30000)
    child.on('message', data => {
      if (data?.type === 'xw-host-result') result = data
    })
    child.once('error', () => {
      clearTimeout(timer)
      reject(new Error('无法启动本机授权程序。'))
    })
    child.once('exit', () => {
      clearTimeout(timer)
      if (result?.deviceId) return resolve(result.deviceId)
      if (result?.error === 'DEVICE_REVOKED') return reject(new Error('本机授权已撤销，请解除原配对后重新加入。'))
      reject(new Error(operation === 'revoke' ? '本机已停止共享。服务器未确认撤销，请在主机列表中移除离线设备。'
        : '未能授权本机。请检查登录状态及服务是否支持设备授权，再重试。'))
    })
  })
}

function readWorkspaceGrant(MessageChannelMain, contents, endpoint, account, generation, verifyOnly = false) {
  const { port1, port2 } = new MessageChannelMain()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(), 5000)
    function finish(data) {
      clearTimeout(timer)
      port1.close()
      if (data?.endpoint !== endpoint || data.account !== account || typeof data.deviceId !== 'string' || !data.deviceId ||
          typeof data.generation !== 'string' || !data.generation || (generation && data.generation !== generation) ||
          (generation && !verifyOnly ? typeof data.accessToken !== 'string' || data.accessToken.length < 16 || data.accessToken.length > 8192 :
            data.accessToken !== undefined)) {
        return reject(new Error('登录状态已变化，请重新登录后再试。'))
      }
      resolve(data)
    }
    port1.once('message', event => finish(event.data))
    port1.start()
    try { contents.postMessage('desktop:host-grant', { endpoint, account, generation, verifyOnly }, [port2]) }
    catch { port2.close(); finish() }
  })
}

module.exports = { sharingStore, publishedEnv, attachUnlock, authorizeHost, readWorkspaceGrant }
