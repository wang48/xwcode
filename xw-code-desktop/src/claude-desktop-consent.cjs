const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const capabilities = {
  read: '仅可查看，不能续聊或使用工具。',
  text: '可文字续聊，不能使用工具。',
  acp: '可续聊并在这台电脑上使用工具执行任务。',
}

// A local login can change while its underlying store account stays the same.
// A new enrollment at the same address must also start with no desktop access.
function desktopConsent(dataDir, credentials, publication, bindAddress) {
  const identity = publication
    ? ['published', publication.endpoint, publication.account, publication.id, publication.deviceId]
    : ['local', credentials.account, credentials.storeAccount ?? credentials.account]
  const scope = crypto.createHash('sha256').update(JSON.stringify([path.resolve(dataDir), ...identity])).digest('hex')
  const file = path.join(dataDir, 'claude-desktop-consent.json')
  const localOnly = !publication && bindAddress === '127.0.0.1'
  // Older versions ignore new fields. Give a new loopback-only approval a
  // distinct persisted scope so even a rollback cannot turn it into LAN access.
  const saveScope = localOnly ? crypto.createHash('sha256').update('loopback:' + scope).digest('hex') : scope
  let mode = ''
  let automatic = false
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'))
    if ((record.scope === scope || record.scope === saveScope) &&
        typeof record.mode === 'string' && Object.hasOwn(capabilities, record.mode)) mode = record.mode
  } catch (error) {
    // A recorded opt-out, an unreadable record or a different account is
    // never a first run. Only the loopback Host can use an unsaved default.
    automatic = localOnly && error.code === 'ENOENT'
  }

  function save(next) {
    if (next === '' && publication) return fs.rmSync(file, { force: true })
    if (next !== '' && !Object.hasOwn(capabilities, next)) throw new Error('未知的 Claude 桌面端权限。')
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const tmp = file + '.' + crypto.randomUUID()
    try {
      fs.writeFileSync(tmp, JSON.stringify({ scope: saveScope, mode: next }), { flag: 'wx', mode: 0o600 })
      fs.renameSync(tmp, file)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }
  return { scope, mode, localOnly, automatic, save }
}

async function probeDesktop(integration, adapter) {
  try {
    const { installed, mode, binary } = await integration({ adapter: Boolean(adapter) })
    if (installed !== true || typeof mode !== 'string' || !Object.hasOwn(capabilities, mode)) return
    // An adapter entry alone cannot supply a missing CLI. History is still usable.
    if (mode === 'read') return { mode, binary: '' }
    if (Boolean(adapter) !== (mode === 'acp') || typeof binary !== 'string' || !path.isAbsolute(binary)) return
    return { mode, binary }
  } catch { /* Keep probe failures and CLI paths out of IPC responses. */ }
}

function desktopConfirmation(service, account, mode, enable, requestText = false, localOnly = false) {
  const action = requestText ? '启用文字续聊' : enable ? '启用' : '停用'
  if (localOnly) return {
    type: 'warning', defaultId: 0, cancelId: 0, buttons: ['取消', action],
    message: requestText ? '允许在本机的 Claude 桌面端 Code 会话中发送文字？' : `${action}本机 Claude 桌面端的 Code 项目？`,
    detail: [service, `账号 ${account}`,
      enable ? `仅在本机查看 Claude 和 Claude-3p 的 Code 项目历史，不包括普通聊天。${capabilities[mode]}远程共享需要另行确认。`
        : '停用后 XW Code 将不再显示这些项目。原会话保留在本机。',
      '将重启本机会话服务（Host），可能中断正在运行的任务。',
    ].join('\n'),
  }
  return {
    type: 'warning', defaultId: 0, cancelId: 0, buttons: ['取消', action],
    message: requestText ? '允许此账号在已有的 Claude 桌面端 Code 会话中发送文字？' : `${action} Claude 桌面端的 Code 项目共享？`,
    detail: [service, `账号 ${account}`,
      enable ? `该服务下登录此账号的设备能查看本机 Claude 和 Claude-3p 配置中的 Code 项目历史，不包括普通聊天。${capabilities[mode]}`
        : '该账号的设备将不能再通过此功能查看本机 Claude 和 Claude-3p 的 Code 项目历史。原会话保留在本机。',
      '将重启本机会话服务（Host），可能中断正在运行的任务。' + (enable ? '重启应用后授权仍然有效。' : ''),
    ].join('\n'),
  }
}

module.exports = { desktopConsent, probeDesktop, desktopConfirmation }
