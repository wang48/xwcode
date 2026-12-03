// The bridge resolves the account and endpoint of the workspace behind Settings.
let hostDirectory = null
let hostDetailsRoute = null
let hostListScroll = 0
let hostRequest = 0
let hostsLoading = false
let removingHost = false
const hostsPanel = document.querySelector('[data-panel=hosts]')
const addHostDialog = el('add-host-dialog')
const removeHostDialog = el('remove-host-dialog')

function resetHostManagement() {
  hostRequest++
  hostsLoading = false
  hostDirectory = null
  hostDetailsRoute = null
  hostListScroll = 0
  if (addHostDialog.open) addHostDialog.close()
  if (removeHostDialog.open) removeHostDialog.close()
  renderHostDirectory('正在读取主机…')
  el('host-server-login').hidden = true
}

function hostStatus(host) {
  if (host.online && host.deviceId === hostDirectory?.activeHostId) return '已连接'
  return host.online ? '在线' : '离线'
}

function hostPlatform(host) {
  return platformNames[String(host.platform).toLowerCase()] || host.platform || '未知系统'
}

function lastSeen(host) {
  return host.lastSeenAt > 0 ? clientTime.format(new Date(host.lastSeenAt)) : ''
}

function hostListItem(host) {
  const item = document.createElement('li')
  item.dataset.hostId = host.deviceId
  const identity = document.createElement('div')
  const name = document.createElement('strong')
  name.textContent = host.name || '未命名主机'
  const summary = document.createElement('small')
  const suffix = host.deviceId.slice(-6)
  const identifier = hostDirectory.hosts.some(other => other.deviceId !== host.deviceId && other.deviceId.endsWith(suffix))
    ? host.deviceId : suffix
  const seen = !host.online && lastSeen(host)
  summary.textContent = [hostPlatform(host), identifier, seen && '上次在线 ' + seen].filter(Boolean).join(' · ')
  summary.title = host.deviceId
  identity.append(name, summary)
  const status = document.createElement('span')
  status.className = 'status'
  status.dataset.state = host.online ? 'online' : 'idle'
  status.textContent = hostStatus(host)
  const details = endpointAction('详情', () => {
    hostListScroll = document.querySelector('main').scrollTop
    if (host.section.startsWith('hosts/local/')) selectPage(host.section)
    else navigatePage(host.section)
  })
  details.dataset.hostDetails = host.deviceId
  details.setAttribute('aria-label', (host.name || '未命名主机') + ' · ' + identifier + ' 的主机详情')
  item.append(identity, status, details)
  return item
}

function renderHostDirectory(message) {
  const hosts = hostDirectory?.hosts || []
  const selected = hosts.find(host => host.section === hostDetailsRoute)
  el('managed-host-overview').hidden = Boolean(hostDetailsRoute)
  el('managed-host-detail').hidden = !hostDetailsRoute
  el('add-host').disabled = !hostDirectory?.account
  if (hostDetailsRoute && !selected) {
    // The host can be removed or its account switched while the user is away.
    // Keep Back available even if this history entry no longer resolves.
    el('managed-host-name').textContent = '主机详情'
    el('managed-host-detail-status').textContent = message || (hostDirectory ? '当前服务器账号下找不到这台主机。' : '正在读取主机…')
    el('managed-host-detail-status').hidden = false
    el('managed-host-properties').replaceChildren()
    el('remove-host').hidden = true
    return
  }
  if (selected) {
    el('managed-host-detail-status').hidden = true
    el('managed-host-name').textContent = selected.name || '未命名主机'
    const properties = [
      ['状态', hostStatus(selected)], ['系统', hostPlatform(selected)], ['设备 ID', selected.deviceId],
      ['服务器', hostDirectory.endpoint], ['账号', hostDirectory.account],
      ['上次在线', lastSeen(selected)], ['Host 客户端版本', selected.clientVersion], ['Harness 版本', selected.harnessVersion],
    ]
    el('managed-host-properties').replaceChildren(...properties.filter(([, value]) => value).map(([label, value]) => {
      const row = document.createElement('div')
      row.className = 'setting-row'
      const term = document.createElement('dt')
      term.textContent = label
      const definition = document.createElement('dd')
      definition.textContent = value
      row.append(term, definition)
      return row
    }))
    el('remove-host').hidden = selected.online || selected.deviceId === hostDirectory.activeHostId
    return
  }
  el('managed-host-scope').textContent = hostDirectory?.endpoint || (hostDirectory ? '尚未连接服务器' : '—')
  el('managed-host-account').textContent = hostDirectory?.account || ''
  el('managed-host-message').textContent = message ?? (!hostDirectory?.account ? '登录服务器后可管理账号下的主机。'
    : hosts.length ? '' : '当前账号还没有主机。')
  el('host-server-login').hidden = !hostDirectory?.endpoint || Boolean(hostDirectory.account)
  const sorted = hosts.slice().sort((a, b) => Number(b.online) - Number(a.online) ||
    (a.name || '').localeCompare(b.name || '', 'zh-CN') || a.deviceId.localeCompare(b.deviceId))
  el('managed-host-list').replaceChildren(...sorted.map(hostListItem))
}

async function refreshManagedHosts() {
  if (hostsPanel.hidden || hostsLoading || removeHostDialog.open || addHostDialog.open) return
  const request = ++hostRequest
  hostsLoading = true
  el('refresh-hosts').disabled = true
  try {
    const snapshot = await bridge.getManagedHosts()
    if (request !== hostRequest || removeHostDialog.open || addHostDialog.open) return
    // An already-running development process can serve the new settings document
    // without supporting detail routes. Keep these account-scoped visits local.
    const directory = { ...snapshot, hosts: snapshot.hosts.map(host => host.section ? host : {
      ...host, section: 'hosts/local/' + JSON.stringify([snapshot.endpoint, snapshot.account, host.deviceId]),
    }) }
    if (JSON.stringify(directory) !== JSON.stringify(hostDirectory)) {
      hostDirectory = directory
      const focused = document.activeElement?.dataset.hostDetails
      renderHostDirectory()
      if (focused) el('managed-host-list').querySelector('[data-host-details="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true })
    }
  } catch (error) {
    if (request !== hostRequest || removeHostDialog.open || addHostDialog.open) return
    hostDirectory = null
    renderHostDirectory(error.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || '读取主机失败，请刷新重试。')
  } finally {
    if (request === hostRequest) {
      hostsLoading = false
      el('refresh-hosts').disabled = false
    }
  }
}

el('refresh-hosts').onclick = refreshManagedHosts
el('host-server-login').onclick = () => run(bridge.returnHome)
function isHostDetailsRoute(section) {
  return typeof section === 'string' && section.startsWith('hosts/')
}
function selectHostManagement(section) {
  const previous = hostDetailsRoute
  hostDetailsRoute = isHostDetailsRoute(section) ? section : null
  if (previous !== hostDetailsRoute) {
    if (addHostDialog.open) addHostDialog.close()
    if (removeHostDialog.open) removeHostDialog.close()
  }
  renderHostDirectory()
  if (hostDetailsRoute && hostDetailsRoute !== previous) el('host-back').focus({ preventScroll: true })
  if (!hostDetailsRoute && previous) {
    document.querySelector('main').scrollTop = hostListScroll
    const host = hostDirectory?.hosts.find(item => item.section === previous)
    const rowButton = host && el('managed-host-list').querySelector('[data-host-details="' + CSS.escape(host.deviceId) + '"]')
    const focusTarget = rowButton || document.querySelector('[data-page=hosts]') || el('managed-host-overview')
    focusTarget.focus({ preventScroll: true })
  }
  void refreshManagedHosts()
}
el('host-back').onclick = () => navigatePage('hosts')

// Only interpolate simple literals; unusual account names and loopback addresses are entered on the target.
function hostSetupCommand() {
  const { endpoint, account } = hostDirectory
  const target = el('host-shell').value
  const ps = target.endsWith('powershell')
  const installed = !target.startsWith('source-')
  el('host-setup-instructions').textContent = !installed ? '在目标电脑上打开已构建的 xw-code-host 目录，粘贴以下命令。'
    : ps ? '在目标电脑上打开 XW Code 的安装文件夹（含 XW Code.exe），右键选择「在终端中打开」，在 PowerShell 中粘贴以下命令。'
    : '将 XW Code.app 放入目标 Mac 的「应用程序」文件夹，在「终端」中粘贴以下命令。'
  const origin = new URL(endpoint)
  const local = /^(?:localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0|\[::\])$/i.test(origin.hostname)
  el('host-loopback').hidden = !local
  const safeLiteral = /^[a-z0-9.:/@%_+\[\]-]+$/i
  const inputs = [
    ['serverAddress', '目标电脑可访问的服务器地址', local ? '' : endpoint],
    ['serverAccount', '服务器账号', account],
  ]
  const lines = inputs.map(([key, prompt, value]) => {
    if (value && safeLiteral.test(value)) return (ps ? '$' + key + ' = ' : key + '=') + "'" + value + "'"
    return ps ? '$' + key + " = Read-Host '" + prompt + "'" : "printf '%s' '" + prompt + "： '; IFS= read -r " + key
  })
  const flags = ' --reauthorize --server-url "$serverAddress" --email "$serverAccount"'
  const program = !installed ? 'npm run standalone --' : ps ? '& ".\\XW Code.exe" ".\\resources\\resources\\host\\standalone.mjs"'
    : 'ELECTRON_RUN_AS_NODE=1 "$app/MacOS/XW Code" "$app/Resources/resources/host/standalone.mjs"'
  return ps ? ['& {', ...lines.map(line => '  ' + line),
    "  $secret = Read-Host '服务器密码' -AsSecureString",
    '  $previousPassword = $env:DSH_SERVER_PASSWORD',
    ...(installed ? ['  $previousNodeMode = $env:ELECTRON_RUN_AS_NODE'] : []),
    '  try {',
    "    $env:DSH_SERVER_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password",
    ...(installed ? ["    $env:ELECTRON_RUN_AS_NODE = '1'"] : []),
    '    ' + program + flags + (installed ? ' | Out-Host' : ''),
    '  } finally {',
    '    $env:DSH_SERVER_PASSWORD = $previousPassword',
    ...(installed ? ['    $env:ELECTRON_RUN_AS_NODE = $previousNodeMode'] : []),
    '    $secret.Dispose()',
    '  }',
    '}',
  ].join('\n') : ['(', ...lines, "printf '%s' '服务器密码： '; IFS= read -rs DSH_SERVER_PASSWORD; echo",
    'export DSH_SERVER_PASSWORD', ...(installed ? ["app='/Applications/XW Code.app/Contents'"] : []), program + flags, ')'].join('\n')
}

el('host-shell').value = /Mac/i.test(navigator.platform) ? 'bash' : 'powershell'
function renderHostCommand() {
  el('host-command').textContent = hostSetupCommand()
  el('copy-host-command').textContent = '复制连接命令'
}
el('add-host').onclick = () => {
  if (!hostDirectory?.account) return
  renderHostCommand()
  addHostDialog.showModal()
}
el('host-shell').onchange = renderHostCommand
el('copy-host-command').onclick = () => run(async () => {
  await bridge.copyText(el('host-command').textContent)
  el('copy-host-command').textContent = '已复制'
})
el('close-add-host').onclick = () => addHostDialog.close()
addHostDialog.addEventListener('close', () => void refreshManagedHosts())

let removeTarget = null
el('remove-host').onclick = () => {
  const host = hostDirectory?.hosts.find(item => item.section === hostDetailsRoute)
  if (!host || host.online) return
  removeTarget = { endpoint: hostDirectory.endpoint, account: hostDirectory.account, deviceId: host.deviceId }
  el('remove-host-description').textContent = '将从 ' + hostDirectory.endpoint + ' 移除「' +
    (host.name || '未命名主机') + '」（' + host.deviceId + '）的授权。再次使用时需要在这台电脑上重新授权，已有会话保留在电脑上。'
  const password = el('remove-host-password')
  password.value = ''
  password.required = hostDirectory.requiresPassword
  el('remove-host-auth').hidden = !password.required
  el('remove-host-error').textContent = ''
  removeHostDialog.showModal()
  if (password.required) password.focus()
}
el('cancel-remove-host').onclick = () => removeHostDialog.close()
removeHostDialog.addEventListener('cancel', event => { if (removingHost) event.preventDefault() })
removeHostDialog.addEventListener('close', () => {
  // A close event can arrive after a new confirmation has already opened.
  if (removeHostDialog.open) return
  removeTarget = null
  el('remove-host-password').value = ''
})
el('remove-host-form').onsubmit = async event => {
  event.preventDefault()
  if (!removeTarget || removingHost) return
  const target = removeTarget
  const section = hostDetailsRoute
  const password = el('remove-host-password')
  removingHost = true
  el('cancel-remove-host').disabled = el('confirm-remove-host').disabled = true
  el('remove-host-error').textContent = ''
  try {
    await bridge.removeManagedHost({ ...target, ...(password.required ? { password: password.value } : {}) })
    removeHostDialog.close()
    if (!hostsPanel.hidden && hostDirectory?.endpoint === target.endpoint && hostDirectory.account === target.account) {
      hostDirectory = { ...hostDirectory, hosts: hostDirectory.hosts.filter(host => host.deviceId !== target.deviceId) }
      hostRequest++
      hostsLoading = false
      if (hostDetailsRoute === section) navigatePage('hosts')
      else renderHostDirectory()
      notice('已移除主机')
    }
  } catch (error) {
    el('remove-host-error').textContent = error.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || '移除失败，请重试。'
    if (password.required && removeHostDialog.open) password.focus()
  } finally {
    password.value = ''
    el('cancel-remove-host').disabled = el('confirm-remove-host').disabled = false
    removingHost = false
  }
}
