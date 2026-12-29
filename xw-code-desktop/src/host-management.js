// The bridge resolves the account and endpoint of the workspace behind Settings.
let hostDirectory = null
let hostDetailsRoute = null
let hostListScroll = 0
let hostRequest = 0
let hostsLoading = false
let removingHost = false
function joiningComputer() {
  return ['join', 'hosts-join'].includes(currentSection)
}
let inviteFromHosts = false
let invitePending = false
const hostsPanel = document.querySelector('[data-panel=hosts]')
const addHostDialog = el('add-host-dialog')
const removeHostDialog = el('remove-host-dialog')

function resetHostManagement() {
  hostRequest++
  invitePending = false
  hostsLoading = false
  hostDirectory = null
  if (hostDetailsRoute) el('join-actions').before(el('claude-desktop'))
  hostDetailsRoute = null
  hostListScroll = 0
  if (addHostDialog.open) addHostDialog.close()
  if (removeHostDialog.open) removeHostDialog.close()
  renderHostDirectory('正在读取电脑列表…')
  sharingSnapshot = undefined
  el('computer-sharing').hidden = true
  el('claude-desktop').hidden = true
}

function hostStatus(host) {
  if (host.online && host.deviceId === hostDirectory?.activeHostId) return '正在使用'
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
  const identity = document.createElement('span')
  const name = document.createElement('strong')
  name.textContent = host.name || '未命名电脑'
  name.title = name.textContent
  const summary = document.createElement('small')
  const suffix = host.deviceId.slice(-6)
  const identifier = hostDirectory.hosts.some(other => other.deviceId !== host.deviceId && other.deviceId.endsWith(suffix))
    ? host.deviceId : suffix
  const seen = !host.online && lastSeen(host)
  const duplicate = hostDirectory.hosts.some(other => other.deviceId !== host.deviceId && other.name === host.name)
  const local = hostDirectory.thisHostId === host.deviceId
  summary.textContent = [local && '这台电脑', hostPlatform(host), duplicate && identifier, seen && '上次在线 ' + seen].filter(Boolean).join(' · ')
  summary.title = host.deviceId
  identity.append(name, summary)
  const status = document.createElement('span')
  status.className = 'status'
  status.dataset.state = host.online ? 'online' : 'idle'
  status.textContent = hostStatus(host)
  const details = endpointAction('', () => {
    hostListScroll = document.querySelector('main').scrollTop
    if (host.section.startsWith('hosts/local/')) selectPage(host.section)
    else navigatePage(host.section)
  })
  details.dataset.hostDetails = host.deviceId
  details.className = 'navigation-row'
  details.setAttribute('aria-label', [name.textContent, summary.textContent, status.textContent, '查看电脑详情'].join('，'))
  details.append(el('computer-icon').content.cloneNode(true), identity, status)
  item.append(details)
  return item
}

function renderHostDirectory(message) {
  const hosts = hostDirectory?.hosts || []
  const selected = hosts.find(host => host.section === hostDetailsRoute)
  renderComputerActions()
  el('managed-host-overview').hidden = Boolean(hostDetailsRoute)
  el('managed-host-detail').hidden = !hostDetailsRoute
  if (hostDetailsRoute) renderClaudeDesktop(sharingSnapshot?.claudeDesktop)
  if (hostDetailsRoute && !selected) {
    // The host can be removed or its account switched while the user is away.
    // Keep Back available even if this history entry no longer resolves.
    el('managed-host-name').textContent = '电脑详情'
    el('managed-host-detail-status').textContent = message || (hostDirectory ? '这个账号里找不到这台电脑。' : '正在读取电脑列表…')
    el('managed-host-detail-status').hidden = false
    el('managed-host-properties').replaceChildren()
    el('remove-host').hidden = true
    return
  }
  if (selected) {
    el('managed-host-detail-status').hidden = true
    el('managed-host-name').textContent = selected.name || '未命名电脑'
    const properties = [
      ['状态', hostStatus(selected)], ['系统', hostPlatform(selected)], ['设备 ID', selected.deviceId],
      ['连接方式', selected.deviceId === hostDirectory.thisHostId
        ? hostDirectory.requiresPassword ? '通过已配对账号访问本机' : '本机工作区' : '通过账号访问其他电脑'],
      ['登录地址', hostDirectory.endpoint], ['账号', hostDirectory.account],
      ['上次在线', lastSeen(selected)], ['电脑端版本', selected.clientVersion], ['Harness 版本', selected.harnessVersion],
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
  const signedIn = Boolean(hostDirectory?.account)
  el('computer-signin').hidden = !hostDirectory || signedIn
  el('add-host').hidden = !signedIn
  el('refresh-hosts').hidden = !signedIn && !!hostDirectory && !hostDirectory.endpoint
  el('managed-host-scope').textContent = signedIn ? hostDirectory.endpoint : '选择或输入登录地址'
  el('managed-host-account').textContent = hostDirectory?.account || '使用其他电脑'
  el('switch-address').hidden = !signedIn
  el('manage-endpoints').dataset.destination = signedIn ? 'endpoints' : 'use-computer'
  el('managed-host-message').textContent = message ?? (signedIn && !hosts.length ? '还没有添加电脑' : '')
  if (sharingSnapshot) renderSharing(sharingSnapshot)
  else if (joiningComputer()) renderJoin()
  const sorted = hosts.slice().sort((a, b) => Number(b.online) - Number(a.online) ||
    (a.name || '').localeCompare(b.name || '', 'zh-CN') || a.deviceId.localeCompare(b.deviceId))
  el('managed-host-list').replaceChildren(...sorted.map(hostListItem))
}

let sharingSnapshot
let sharingBusy = false
let openingComputer = false
function renderComputerActions() {
  const data = sharingSnapshot
  const own = hostDirectory?.hosts.find(host => host.deviceId === hostDirectory.thisHostId)
  const selected = hostDirectory?.hosts.find(host => host.section === hostDetailsRoute)
  const available = data?.attached && bridge.openManagedComputer
  el('managed-workspace-settings').hidden = !available || !selected
  el('managed-connect-row').hidden = !available || !selected?.online || selected.deviceId === hostDirectory.activeHostId
  const open = el('open-own-computer')
  open.hidden = !bridge.openThisComputer || !data?.route || joiningComputer() ||
    ['paused', 'locked'].includes(data.route) || Boolean(own && (!own.online || own.deviceId === hostDirectory.activeHostId))
  open.disabled = openingComputer
  if (open.hidden) return
  const route = data.route === 'paired' ? '通过已配对账号打开' :
    data.route === 'network' ? '确认网络范围后开启' :
    data.route === 'running' && !data.privateWorkspace ? '本机服务已开启' : '仅本机，无需配置登录地址'
  el('own-computer-route').textContent = [data.computer, route].filter(Boolean).join(' · ')
}

function openComputer(action) {
  return run(async () => {
    if (openingComputer) return
    openingComputer = true
    renderComputerActions()
    try { await action() }
    finally { openingComputer = false; renderComputerActions() }
  })
}
el('managed-workspace-settings').onclick = () => openComputer(() => bridge.openManagedComputer(hostDetailsRoute, 'settings'))
el('managed-connect').onclick = () => openComputer(() => bridge.openManagedComputer(hostDetailsRoute, 'connect'))
el('open-own-computer').onclick = () => openComputer(() => {
  const own = hostDirectory?.hosts.find(host => host.deviceId === hostDirectory.thisHostId)
  if (own && sharingSnapshot?.attached) return bridge.openManagedComputer(own.section, 'connect')
  return bridge.openThisComputer()
})
async function refreshSharing() {
  if (!bridge.getHostSharing || sharingBusy) return
  const request = hostRequest
  const data = await bridge.getHostSharing()
  if (request !== hostRequest || sharingBusy || hostsPanel.hidden) return
  sharingSnapshot = data
  renderSharing(data)
}
function renderJoin(data, mayJoin, same) {
  const target = data?.target
  const enabled = same && target.enabled
  const online = enabled && target.online
  const failed = enabled && ['error', 'disabled', 'missing', 'stopped'].includes(target.status)
  const complete = !!data && !!hostDirectory?.account
  const heading = currentSection === 'hosts-join' ? el('page-title') : el('join-title')
  heading.textContent = online ? '这台电脑已上线' : failed ? '这台电脑未能上线' : enabled ? '正在连接这台电脑' : '添加这台电脑'
  el('join-identity').hidden = !complete
  el('join-name').textContent = data?.computer || ''
  el('join-account').textContent = hostDirectory?.account || ''
  el('join-endpoint').textContent = hostDirectory?.endpoint || ''
  el('join-intro').textContent = data?.error || (!complete ? hostDirectory ? '请先登录。' : el('managed-host-message').textContent
    : online ? '在其他设备的电脑列表中选择这台电脑。'
    : enabled && target.issue ? target.issue
    : failed ? '已授权，但无法连接。请检查网络后重试。'
    : enabled ? '已允许远程访问，正在等待上线。'
    : mayJoin ? '该账号的设备可以查看本机会话、发送消息和执行任务。'
    : target && !same ? target.enabled ? '正在与其他账号共享。请在「我的电脑」停止共享，再解除配对。' : '请先在「我的电脑」解除与其他账号的配对。'
    : '无法添加，请检查登录地址和共享设置。')
  el('join-note').textContent = enabled ? '请保持 XW Code 运行。退出登录不会停止共享。'
    : mayJoin ? '确认后才会共享。取消会保留登录。' : ''
  el('join-back').textContent = online && data.attached ? '进入本机会话' : enabled ? (currentSection === 'hosts-join' ? '返回电脑列表' : '完成') : '取消'
  el('join-back').className = enabled ? 'primary' : 'flow-link'
  el('join-manage').hidden = currentSection === 'hosts-join' || (!target && !data?.error)
  el('join-retry').hidden = !failed && (!!hostDirectory || hostsLoading)
  el('join-retry').textContent = failed ? '重试连接' : '重新检查'
  el('join-retry').onclick = () => run(async () => {
    if (failed) await bridge.retryHost()
    await refreshManagedHosts()
  })
}
function claudeDesktopDetail(access) {
  if (access.stopping) return ''
  if (!access.enabled) return '启用后可查看这台电脑上 Claude 的本地 Code 会话。'
  if (!access.mode) return ''
  const result = access.catalog
  if (!result) return '等待核对会话。请保持这台电脑在线。'
  if (result.count > 0) return `已找到 ${result.count} 条本机 Code 会话。回到会话列表，搜索「桌面端」。`
  return {
    empty: '未找到本机记录。请在 Claude 的 Code 标签页打开本地项目。',
    unreadable: '无法读取会话记录。请检查 XW Code 的文件访问权限。',
    identity: '无法确认会话编号。请在 Claude 的 Code 标签页重新打开原会话。',
    excluded: '未找到可用的本地 Code 会话。已归档、远程和普通聊天不会显示。',
    pending: '会话正在导入或回退。请在 Claude 的 Code 标签页完成或取消操作，再刷新会话列表。',
    project: '无法打开原项目。请确认项目文件夹或工作树仍在原位置。',
    history: '无法读取本机历史。请在这台电脑的 Claude 中确认能打开原会话。',
    mismatch: '会话记录与本机历史不符。请在 Claude 中核对原项目和会话。',
    conflict: '同一会话的多条记录有冲突。请在 Claude 中核对原项目和归档状态。',
  }[result.reason] ?? '未找到可核对的本地 Code 会话。'
}
function canManageClaudeDesktop(access) {
  if (!access || !bridge.setClaudeDesktop || (access.section ?? 'hosts') !== currentSection) return false
  if (currentSection === 'hosts') return true
  return hostDetailsRoute === currentSection && hostDirectory?.thisHostId && hostDirectory.hosts.some(host =>
    host.section === hostDetailsRoute && host.deviceId === hostDirectory.thisHostId)
}
function renderClaudeDesktop(access) {
  const row = el('claude-desktop')
  row.hidden = !canManageClaudeDesktop(access)
  const detail = el('claude-desktop-detail')
  const text = row.hidden ? '' : claudeDesktopDetail(access)
  if (detail.textContent !== text) detail.textContent = text
  if (row.hidden) return
  const button = el('toggle-claude-desktop')
  const mode = { read: '仅查看', text: '可文字续聊', acp: '可使用工具' }[access.mode]
  el('claude-desktop-status').textContent = access.stopping ? `${mode} · 重启 XW Code 后停用`
    : access.automatic && mode ? mode + ' · 仅本机自动启用'
    : mode || (access.enabled ? '已授权，暂不可用，请停用后重新启用' : sharingBusy ? '正在确认…' : '未启用')
  button.textContent = access.enabled ? '停用' : '启用'
  button.setAttribute('aria-label', `${button.textContent} Claude 桌面端`)
  button.disabled = sharingBusy || access.busy
  const textButton = el('enable-claude-text')
  textButton.hidden = !access.canRequestText
  textButton.disabled = textButton.hidden || button.disabled
}
async function changeClaudeDesktop(requestText) {
  const access = sharingSnapshot?.claudeDesktop
  if (!canManageClaudeDesktop(access) || sharingBusy || access.busy) return
  if (requestText && !access.canRequestText) return
  sharingBusy = true
  renderClaudeDesktop(access)
  if (requestText) el('enable-claude-text').textContent = '正在确认…'
  try {
    await bridge.setClaudeDesktop(requestText ? 'text' : !access.enabled, access.token)
  } finally {
    if (requestText) el('enable-claude-text').textContent = '启用文字续聊'
    sharingBusy = false
    await refreshSharing()
  }
}
el('toggle-claude-desktop').onclick = () => run(() => changeClaudeDesktop(false))
el('enable-claude-text').onclick = () => run(() => changeClaudeDesktop(true))
function renderSharing(data) {
  renderComputerActions()
  renderClaudeDesktop(data.claudeDesktop)
  const current = data.target
  const same = current && current.endpoint === hostDirectory?.endpoint && current.account === hostDirectory?.account
  const mayJoin = !data.error && data.canJoin && hostDirectory?.account && (!current || same) && !current?.enabled
  el('computer-sharing').hidden = !current && !data.error && !hostDirectory?.account
  const listed = hostDirectory?.hosts.some(host => host.deviceId === hostDirectory.thisHostId)
  el('sharing-computer').textContent = listed ? '本机远程访问' : data.computer || '这台电脑'
  const state = !current?.enabled ? '已停止共享' : current.online ? '正在共享'
    : ['error', 'stopped', 'disabled', 'missing'].includes(current.status) ? '未能上线' : '正在连接'
  let description
  if (current) {
    const note = current.enabled ? '退出登录或切换地址不会停止共享。'
      : same ? '配对已保留。' : '更换账号前需解除配对。'
    description = (current.issue || `${state}。`) + note
  } else if (data.local) {
    description = !data.localOnline ? '尚未上线，请在「应用与维护」检查连接。'
      : data.localOnly ? '仅本机可用' : data.localAddresses?.length ? '允许局域网登录' : '暂无可用的内网地址'
  } else {
    description = mayJoin ? '尚未共享' : '请用 HTTPS 或可信内网地址登录。'
  }
  el('sharing-state').textContent = data.error || description
  // The current login may differ from the account that still has remote access.
  el('sharing-target').hidden = !current || same
  el('sharing-target').textContent = current && !same ? `配对账号 ${current.account}  ${current.endpoint}` : ''
  el('share-computer').hidden = !mayJoin
  el('share-computer').textContent = current ? '恢复共享' : joiningComputer() ? '允许远程访问这台电脑' : '添加这台电脑'
  el('connect-phone').hidden = !data.local || Boolean(current)
  if (joiningComputer()) renderJoin(data, mayJoin, same)
  if (invitePending && hostDirectory?.account) {
    invitePending = false
    showInvitation()
  }
  el('stop-sharing').hidden = !current?.enabled
  el('revoke-sharing').hidden = !current || current.enabled
}
for (const [id, action] of [['share-computer', 'join'], ['stop-sharing', 'stop'], ['revoke-sharing', 'revoke']]) {
  el(id).onclick = () => run(async () => {
    if (sharingBusy) return
    if (action === 'join' && !joiningComputer()) return navigatePage('hosts-join')
    sharingBusy = true
    const lockNavigation = currentSection === 'hosts-join'
    if (lockNavigation) setComputerBusy(true)
    el('join-back').disabled = true
    el(id).disabled = true
    try {
      const changed = await bridge.changeHostSharing(action, { id: sharingSnapshot?.target?.id,
        endpoint: hostDirectory?.endpoint, account: hostDirectory?.account })
      if (changed) notice(action === 'join' ? '已允许远程访问，正在检查连接。'
        : action === 'stop' ? '已停止共享，配对已保留。' : '已解除配对。')
    } finally {
      sharingBusy = false
      if (lockNavigation) setComputerBusy(false)
      el('join-back').disabled = false
      el(id).disabled = false
      await refreshSharing()
      await refreshManagedHosts()
    }
  })
}

async function refreshManagedHosts() {
  if (hostsPanel.hidden || hostsLoading || removeHostDialog.open || addHostDialog.open) return
  const request = ++hostRequest
  hostsLoading = true
  el('refresh-hosts').disabled = true
  // A slow directory must not block the local stop button.
  const sharing = refreshSharing().catch(() => {
    if (request === hostRequest && !hostsPanel.hidden) notice('无法读取这台电脑的共享状态，请刷新重试。', 'error')
  })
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
    renderHostDirectory(error.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || '读取电脑列表失败，请刷新重试。')
  } finally {
    if (request === hostRequest) {
      hostsLoading = false
      el('refresh-hosts').disabled = false
      if (joiningComputer() && !hostDirectory) el('join-retry').hidden = false
    }
  }
  return sharing
}

el('refresh-hosts').onclick = refreshManagedHosts
el('connect-phone').onclick = () => navigatePage('hosts-setup')
el('join-manage').onclick = () => navigatePage('hosts')
el('join-back').onclick = () => {
  const own = hostDirectory?.hosts.find(host => host.deviceId === hostDirectory.thisHostId)
  if (own?.online && sharingSnapshot?.target?.enabled && sharingSnapshot.attached) {
    return openComputer(() => bridge.openManagedComputer(own.section, 'connect'))
  }
  if (currentSection === 'hosts-join') backButton.click()
  else void run(bridge.returnHome)
}
function isHostDetailsRoute(section) {
  return typeof section === 'string' && section.startsWith('hosts/')
}
function selectHostManagement(section, from) {
  const joining = joiningComputer()
  if (from !== section) {
    // A directory read or a sharing offer may still belong to the old page.
    hostRequest++
    hostsLoading = false
    sharingSnapshot = undefined
    renderClaudeDesktop(null)
    if (section === 'invite' && from !== 'invite-setup') inviteFromHosts = from === 'hosts'
    invitePending = section === 'invite'
    if (addHostDialog.open) addHostDialog.close()
  }
  hostsPanel.classList.toggle('computer-flow', joining)
  el('managed-host-overview').classList.toggle('flow-body', joining)
  el('join-review').hidden = el('join-actions').hidden = !joining
  if (joining && from !== section) el(section === 'hosts-join' ? 'page-title' : 'join-title').focus({ preventScroll: true })
  const previous = hostDetailsRoute
  hostDetailsRoute = isHostDetailsRoute(section) ? section : null
  if (previous !== hostDetailsRoute) {
    // Move the existing control so search and keyboard navigation keep the same target.
    el(hostDetailsRoute ? 'managed-host-properties' : 'join-actions').before(el('claude-desktop'))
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
  return refreshManagedHosts()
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
el('add-host').onclick = () => navigatePage('invite')
function showInvitation() {
  if (!hostDirectory?.account) return
  const { endpoint, account } = hostDirectory
  const local = /^(?:localhost|127\.[\d.]+|\[::1\]|0\.0\.0\.0|\[::\])$/i.test(new URL(endpoint).hostname)
  const urls = sharingSnapshot?.local ? sharingSnapshot.localAddresses || [] : local ? [] : [endpoint]
  updateUrlOptions(el('other-address'), urls, '')
  el('other-address-row').hidden = !urls.length
  el('copy-other-address').textContent = '复制地址'
  el('other-account').textContent = '账号  ' + account
  el('host-loopback').hidden = urls.length > 0
  el('host-loopback').textContent = sharingSnapshot?.local
    ? '暂无可用的内网地址，请先选择可信网络。'
    : '此地址仅限本机，请向管理员获取其他设备可用的地址。'
  el('other-network').hidden = !sharingSnapshot?.local
  el('other-network').textContent = urls.length ? '查看登录密码' : '允许其他设备登录'
  el('close-add-host').textContent = urls.length ? '刷新电脑列表' : '返回电脑列表'
  el('host-advanced').open = false
  el('host-command').textContent = ''
  addHostDialog.showModal()
  // Start at the next step, leaving the command-line option out of the way.
  el(urls.length ? 'copy-other-address' : sharingSnapshot?.local ? 'other-network' : 'close-add-host').focus()
}
el('other-network').onclick = () => {
  addHostDialog.close()
  navigatePage('invite-setup')
}
el('copy-other-address').onclick = () => run(async () => {
  const address = el('other-address').value
  if (!address) return
  await bridge.copyText(address)
  if (el('other-address').value === address) el('copy-other-address').textContent = '已复制'
})
el('other-address').onchange = () => { el('copy-other-address').textContent = '复制地址' }
el('host-advanced').ontoggle = () => {
  if (el('host-advanced').open && hostDirectory?.account) renderHostCommand()
}
el('host-shell').onchange = renderHostCommand
el('copy-host-command').onclick = () => run(async () => {
  await bridge.copyText(el('host-command').textContent)
  el('copy-host-command').textContent = '已复制'
})
el('close-add-host').onclick = () => addHostDialog.close()
addHostDialog.addEventListener('close', () => {
  if (currentSection !== 'invite' || addHostDialog.open) return
  if (inviteFromHosts) {
    navigatePage('hosts')
    el('add-host').focus({ preventScroll: true })
  } else void run(bridge.returnHome)
})

let removeTarget = null
el('remove-host').onclick = () => {
  const host = hostDirectory?.hosts.find(item => item.section === hostDetailsRoute)
  if (!host || host.online) return
  removeTarget = { endpoint: hostDirectory.endpoint, account: hostDirectory.account, deviceId: host.deviceId }
  el('remove-host-description').textContent = '将从 ' + hostDirectory.endpoint + ' 移除「' +
    (host.name || '未命名电脑') + '」（' + host.deviceId + '）的授权。再次使用时需要在这台电脑上重新授权，已有会话保留在电脑上。'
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
      notice('已移除电脑')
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
