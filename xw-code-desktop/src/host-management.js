// The bridge resolves the account and endpoint of the workspace behind Settings.
let hostDirectory = null
let directoryError = ''
let computerService
let sharingRequest = 0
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
let invitationScroll = 0
const hostsPanel = document.querySelector('[data-panel=hosts]')
const addHostDialog = el('add-host-dialog')
const removeHostDialog = el('remove-host-dialog')

function resetHostManagement() {
  hostRequest++
  sharingRequest++
  invitePending = false
  hostsLoading = false
  hostDirectory = null
  directoryError = ''
  hostDetailsRoute = null
  hostListScroll = 0
  if (addHostDialog.open) addHostDialog.close()
  if (removeHostDialog.open) removeHostDialog.close()
  sharingSnapshot = undefined
  renderHostDirectory()
  el('computer-sharing').hidden = true
  el('claude-desktop').hidden = true
}

function hostStatus(host) {
  if (!host.online) return '离线'
  return connectionStatus(host) || '在线'
}

function connectionStatus(host) {
  if (host.deviceId === hostDirectory?.activeHostId) return '正在使用'
  return { connecting: '连接中', connected: '已连接', disconnected: '连接已断开', error: '连接失败' }[host.connection]
}

// The service that supplies a login address may have a different account
// from the workspace or the Host's sharing target.
function updateComputerService(info, health) {
  const summary = {
    ready: info.phase === 'ready', lan: info.phase === 'ready' && info.network.enabled,
    reachable: health.web && health.server, target: health.target, connection: health.connection,
    hostStatus: info.localHostStatus, account: info.account,
    address: info.urls.find(url => info.setupAddresses?.includes(new URL(url).hostname)),
  }
  if (JSON.stringify(summary) === JSON.stringify(computerService)) return
  computerService = summary
  if (hostsPanel.hidden) return
  renderDirectoryAccount()
  if (sharingSnapshot) renderSharing(sharingSnapshot)
}

function renderDirectoryAccount() {
  const signedIn = Boolean(hostDirectory?.account)
  const endpoint = hostDirectory?.endpoint ?? computerService?.target
  const reachable = endpoint && computerService?.target === endpoint ? computerService.connection : null
  el('add-host').hidden = !signedIn
  el('refresh-hosts').hidden = !endpoint && !directoryError && !!hostDirectory
  el('managed-host-account').textContent = signedIn ? hostDirectory.account
    : directoryError ? '登录状态待确认' : !hostDirectory ? '正在检查登录状态…' : endpoint ? '尚未登录' : '登录其他设备使用的账号'
  el('managed-host-scope').textContent = endpoint
    ? [reachable === false ? '登录地址无法访问' : reachable === true ? '登录地址可访问' : '正在检查登录地址', endpoint].join(' · ')
    : '选择或输入登录地址。登录不会开启本机共享。'
  el('switch-address').textContent = signedIn ? '更换登录地址' : '选择地址'
  el('manage-endpoints').dataset.destination = signedIn ? 'endpoints' : 'use-computer'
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
  summary.textContent = [hostPlatform(host), duplicate && identifier, seen && '上次在线 ' + seen].filter(Boolean).join(' · ')
  summary.title = host.deviceId
  identity.append(name, summary)
  const status = document.createElement('span')
  status.className = 'status'
  status.dataset.state = !host.online || host.connection === 'connecting' ? 'idle'
    : ['error', 'disconnected'].includes(host.connection) ? 'error' : 'online'
  status.textContent = hostStatus(host)
  const details = endpointAction('', () => showHostDetails(host))
  details.dataset.hostDetails = host.deviceId
  details.className = 'navigation-row'
  details.setAttribute('aria-label', [name.textContent, summary.textContent, status.textContent, '查看电脑详情'].join('，'))
  details.append(el('computer-icon').content.cloneNode(true), identity, status)
  item.append(details)
  return item
}

function showHostDetails(host) {
  hostListScroll = document.querySelector('main').scrollTop
  if (host.section.startsWith('hosts/local/')) selectPage(host.section)
  else navigatePage(host.section)
}

function renderHostDirectory() {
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
    el('managed-host-detail-status').textContent = directoryError || (hostDirectory ? '这个账号里找不到这台电脑。' : '正在读取电脑列表…')
    el('managed-host-detail-status').hidden = false
    el('recheck-host').hidden = !directoryError && !hostDirectory
    el('managed-host-properties').replaceChildren()
    el('remove-host').hidden = true
    return
  }
  if (selected) {
    const own = selected.deviceId === hostDirectory.thisHostId
    const offline = own ? '这台电脑未在该账号上线。可返回「我的电脑」打开本机会话。'
      : '目标电脑离线。请唤醒电脑，保持 XW Code 运行并确认已允许访问。'
    const issue = !selected.online ? offline
      : selected.connection === 'error' || selected.connection === 'disconnected' ? '连接已中断。请检查网络和目标电脑后重试。' : ''
    el('managed-host-detail-status').textContent = issue
    el('managed-host-detail-status').hidden = !issue
    el('recheck-host').hidden = selected.online
    el('managed-host-name').textContent = selected.name || '未命名电脑'
    const properties = [
      ['设备状态', selected.online ? '在线' : '离线'], ['客户端连接', connectionStatus(selected) || '未连接'],
      ['系统', hostPlatform(selected)], ['设备 ID', selected.deviceId],
      ['连接方式', own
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
    el('remove-host').hidden = selected.online || selected.deviceId === hostDirectory.activeHostId ||
      selected.deviceId === hostDirectory.thisHostId || ['connecting', 'connected'].includes(selected.connection)
    return
  }
  renderDirectoryAccount()
  const others = hosts.filter(host => host.deviceId !== hostDirectory.thisHostId)
  el('managed-host-message').textContent = directoryError ? directoryError + ' 请检查登录地址和网络，刷新电脑列表重试。'
    : !hostDirectory ? '正在读取电脑列表…' : hostDirectory.account && !others.length
      ? '此账号还没有其他电脑。点「添加另一台电脑」查看在目标电脑上的操作步骤。' : ''
  if (sharingSnapshot) renderSharing(sharingSnapshot)
  else if (joiningComputer()) renderJoin()
  const sorted = others.sort((a, b) => Number(b.online) - Number(a.online) ||
    (a.name || '').localeCompare(b.name || '', 'zh-CN') || a.deviceId.localeCompare(b.deviceId))
  el('managed-host-list').replaceChildren(...sorted.map(hostListItem))
}

let sharingSnapshot
let sharingBusy = false
let openingComputer = false
const hostServiceNames = {
  starting: '正在启动', ready: '已就绪', stopped: '未启动', error: '启动失败', disabled: '已停用', missing: '未安装',
}
function renderComputerActions() {
  const data = sharingSnapshot
  const own = hostDirectory?.hosts.find(host => host.deviceId === hostDirectory.thisHostId)
  const selected = hostDirectory?.hosts.find(host => host.section === hostDetailsRoute)
  const available = data?.attached && bridge.openManagedComputer
  el('managed-workspace-settings').hidden = !available || !selected
  el('managed-connect-row').hidden = !available || !selected?.online || selected.deviceId === hostDirectory.activeHostId ||
    selected.connection === 'connecting'
  el('managed-connect').textContent = selected?.connection === 'connected' ? '切换到这台电脑'
    : ['error', 'disconnected'].includes(selected?.connection) ? '重试连接' : '连接这台电脑'
  el('managed-connect').disabled = el('managed-workspace-settings').disabled = openingComputer
  const details = el('own-computer-details')
  details.hidden = !own
  details.setAttribute('data-host-details', own?.deviceId || '')
  details.onclick = own ? () => showHostDetails(own) : null
  const open = el('open-own-computer')
  open.hidden = !bridge.openThisComputer || joiningComputer()
  const local = data?.localHost
  const status = local?.status || computerService?.hostStatus
  const usingOwn = own?.online && own.deviceId === hostDirectory.activeHostId
  const usingRemote = usingOwn && data?.route === 'direct'
  const usingLocal = local?.current || (usingOwn && data?.local)
  const unavailable = ['disabled', 'missing'].includes(status)
  open.disabled = openingComputer
  open.textContent = openingComputer ? '正在打开…' : unavailable ? '检查本机服务' : usingRemote ? '切换到本机' : usingLocal ? '返回本机会话'
    : status === 'error' ? '重试打开' : data?.route === 'network' ? '确认网络范围' : '打开本机'
  el('own-computer-name').textContent = data?.computer || '本机'
  const agents = status === 'ready' && local?.backends?.map(name =>
    ({ claude: 'Claude', codex: 'Codex', dsh: 'DSH' })[name] || name).join('、')
  el('own-computer-route').textContent = [
    usingRemote ? '正在通过账号使用' : usingLocal && '正在使用',
    status && '本机会话服务' + (hostServiceNames[status] || '状态待确认'), agents,
    unavailable ? (status === 'missing' ? '请安装完整的桌面版' : '请检查启动设置')
      : status === 'stopped' ? '打开后启动，不开启共享'
      : status === 'error' ? '请重试或到「应用与维护」查看日志'
      : !status && (!data ? '正在检查本机会话服务…' : '打开本机会话'),
  ].filter(Boolean).join(' · ')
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
  if (['disabled', 'missing'].includes(sharingSnapshot?.localHost?.status || computerService?.hostStatus)) return navigatePage('tools')
  const own = hostDirectory?.hosts.find(host => host.deviceId === hostDirectory.thisHostId)
  // A different computer may already be selected in this same local page.
  // Navigating to the same URL alone won't change its active connection.
  if (own?.online && sharingSnapshot?.route === 'running' && sharingSnapshot.local && sharingSnapshot.attached &&
      (!sharingSnapshot.localHost || sharingSnapshot.localHost.status === 'ready') &&
      own.deviceId !== hostDirectory.activeHostId && bridge.openManagedComputer) {
    return bridge.openManagedComputer(own.section, 'connect')
  }
  return bridge.openThisComputer()
})
async function refreshSharing() {
  if (sharingBusy) return
  const request = ++sharingRequest
  let data
  try { data = await bridge.getHostSharing() }
  catch { data = { error: '无法读取本机状态，请重新检查。' } }
  if (request !== sharingRequest || sharingBusy || hostsPanel.hidden) return
  sharingSnapshot = data
  renderSharing(data)
}
function renderJoin(data, mayJoin, same) {
  const target = data?.target
  const enabled = same && target.enabled
  const online = enabled && target.online
  const failed = enabled && !online && ['error', 'disabled', 'missing', 'stopped'].includes(target.status)
  const retry = failed && ['error', 'stopped'].includes(target.status)
  const complete = !!data && !!hostDirectory?.account
  const heading = currentSection === 'hosts-join' ? el('page-title') : el('join-title')
  heading.textContent = online ? '这台电脑已上线' : failed ? '这台电脑未能上线' : enabled ? '正在连接这台电脑'
    : same ? '恢复共享' : '允许其他设备访问这台电脑'
  el('join-identity').hidden = !complete
  el('join-name').textContent = data?.computer || ''
  el('join-account').textContent = hostDirectory?.account || ''
  el('join-endpoint').textContent = hostDirectory?.endpoint || ''
  el('join-intro').textContent = data?.error || (!complete ? directoryError || (!data || !hostDirectory ? '正在核对账号和电脑信息…' : '请先登录。')
    : online ? '在其他设备的电脑列表中选择这台电脑。'
    : enabled && target.issue ? target.issue
    : failed ? retry ? '已授权，但无法连接。请检查网络后重试。' : '本机会话服务不可用，请检查启动设置和安装版本。'
    : enabled ? '已允许远程访问，正在等待上线。'
    : mayJoin ? '该账号的设备可以查看本机会话、发送消息和执行任务。'
    : target && !same ? target.enabled ? '正在与其他账号共享。请在「我的电脑」停止共享，再解除配对。' : '请先在「我的电脑」解除与其他账号的配对。'
    : '无法添加，请检查登录地址和共享设置。')
  el('join-note').textContent = enabled ? '请保持 XW Code 运行。退出登录不会停止共享。'
    : mayJoin ? '确认后才会共享。取消会保留登录。' : ''
  el('join-back').textContent = online && data.attached ? '进入本机会话' : enabled ? (currentSection === 'hosts-join' ? '返回电脑列表' : '完成') : '取消'
  el('join-back').className = enabled ? 'primary' : 'flow-link'
  el('join-manage').hidden = currentSection === 'hosts-join' || (!target && !data?.error)
  el('join-retry').hidden = !failed && !data?.error && (!!hostDirectory || hostsLoading)
  el('join-retry').textContent = retry ? '重试连接' : '重新检查'
  el('join-retry').onclick = () => run(async () => {
    if (retry) await bridge.retryHost()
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
  // The same control follows its actual consent scope. A local grant does
  // not enable Claude access for phones, even if a pairing still exists.
  if (currentSection === 'hosts') {
    const section = el(access.localOnly === false ? 'share-this-computer' : 'local-computer')
    if (row.parentElement && row.parentElement !== section) section.append(row)
  }
  const button = el('toggle-claude-desktop')
  const mode = { read: '仅查看', text: '可文字续聊', acp: '可使用工具' }[access.mode]
  el('claude-desktop-status').textContent = access.stopping ? `${mode} · 重启 XW Code 后停用`
    : access.automatic && mode ? mode + ' · 仅本机自动启用'
    : mode || (access.enabled ? '已授权，暂不可用' : sharingBusy ? '正在确认…' : '未启用')
  const scope = access.localOnly === true ? '仅本机可用。'
    : access.localOnly === false ? '共享期间，本机和远程使用相同的 Claude 桌面端权限。' : ''
  const limits = { read: '可查看已核实的 Code 会话，不能发送消息或使用工具。', text: '仅限原会话文字续聊，不能新建会话、切换模型或使用工具。' }
  const needsRecheck = access.enabled && !access.stopping && !access.busy &&
    (!access.mode || (access.mode === 'read' && !access.canRequestText))
  const recovery = needsRecheck
    ? '请检查 Claude Code CLI 版本和登录状态，等任务结束后完全退出并重启 XW Code 重新检测。' : ''
  el('claude-desktop-scope').textContent = scope + (limits[access.mode] || '') + recovery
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
  const mayJoin = !data.error && data.canJoin && !!hostDirectory?.account && (!current || same) && !current?.enabled
  const allowsSetup = !data.error && !current
  const failed = current?.enabled && !current.online && ['error', 'stopped'].includes(current.status)
  const server = computerService
  // Host state arrives before the network health probe. Never display "未共享"
  // for an active LAN listener just because the address check is still pending.
  const lan = allowsSetup && (data.route === 'running' && data.localOnly !== undefined ? !data.localOnly : server?.lan)
  el('computer-sharing').hidden = false
  let title, description
  if (current) {
    title = current.enabled ? '通过账号共享' : '已停止共享'
    const state = current.online ? '已上线' : current.status === 'starting' ? '正在连接' : '未上线'
    description = current.enabled
      ? '已允许远程访问 · ' + state + '。' + (current.issue || (failed ? '请检查网络后重试。' : '退出登录不会停止共享。'))
        + (failed && data.localHost?.current ? '重试将重启会话服务，请先等待任务结束。' : '')
      : '配对和本地会话已保留。' + (same ? '' : '恢复访问需登录原配对账号。')
  } else if (lan) {
    title = '已允许局域网登录'
    description = !server?.ready ? '正在核对本机登录地址…' : !server.reachable ? '本机登录服务无法访问，请检查「自建登录地址」。'
      : !server.address ? '暂无可用的可信内网地址，请检查网络。'
      : !data.localOnline ? '登录地址已开启，本机会话服务尚未上线。'
      : '同一账号的设备可以访问本机。关闭局域网登录会断开这些设备。'
  } else {
    title = '远程访问'
    description = mayJoin ? '未共享。确认后，该账号的设备可以查看会话、发消息和执行任务。'
      : '未共享。允许访问后，手机或其他电脑可继续本机会话。'
  }
  el('sharing-computer').textContent = data.error ? '共享状态待确认' : title
  el('sharing-loading').hidden = true
  el('sharing-state').textContent = data.error || description
  const target = current || (mayJoin ? hostDirectory : null)
  el('sharing-target').textContent = target
    ? [current ? '配对账号' : '待确认账号', target.account, target.endpoint].join(' · ')
    : lan && server ? [server.account, server.address].filter(Boolean).join(' · ') : ''
  el('sharing-target').hidden = !el('sharing-target').textContent
  el('share-computer').hidden = !mayJoin
  el('share-computer').textContent = current ? '恢复共享' : joiningComputer() ? '允许远程访问这台电脑' : '确认共享权限'
  el('connect-phone').hidden = !allowsSetup || !(data.local || server?.ready)
  el('manage-lan').hidden = !lan
  el('host-create-address').hidden = !allowsSetup || !el('connect-phone').hidden
  el('host-server-login').hidden = !!data.error || mayJoin || !!current?.enabled
  el('host-login-title').textContent = current ? '登录原配对账号' : '通过已有账号共享'
  el('host-login-hint').textContent = current ? '核对配对地址和账号后，再确认恢复共享' : '登录后在这台电脑确认访问权限'
  el('computer-signin').hidden = el('host-create-address').hidden && el('host-server-login').hidden
  if (joiningComputer()) renderJoin(data, mayJoin, same)
  if (invitePending) renderInvitation()
  el('stop-sharing').hidden = !current?.enabled
  el('revoke-sharing').hidden = !current || current.enabled || !!data.error
  el('retry-sharing').hidden = !failed || !!data.error
  el('refresh-sharing').hidden = !data.error && !(current?.enabled && !current.online && !failed)
  for (const id of ['share-computer', 'stop-sharing', 'revoke-sharing', 'retry-sharing']) el(id).disabled = sharingBusy || !!data.error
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
      const target = action === 'join' ? hostDirectory : sharingSnapshot?.target
      const changed = await bridge.changeHostSharing(action, { id: sharingSnapshot?.target?.id,
        endpoint: target?.endpoint, account: target?.account })
      if (changed) notice(action === 'join' ? '已允许远程访问，正在检查连接。'
        : action === 'stop' ? '已停止共享，配对和本地会话已保留。' : '已解除配对，本地会话已保留。')
      else notice('已取消，原有共享设置未变。')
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
  if (hostsPanel.hidden || removeHostDialog.open || (addHostDialog.open && !invitePending)) return
  if (hostsLoading) return refreshSharing()
  const request = ++hostRequest
  hostsLoading = true
  el('recheck-host').disabled = el('refresh-hosts').disabled = true
  // A slow directory must not block the local stop button.
  const sharing = refreshSharing()
  try {
    const snapshot = await bridge.getManagedHosts()
    if (request !== hostRequest || removeHostDialog.open || (addHostDialog.open && !invitePending)) return
    // An already-running development process can serve the new settings document
    // without supporting detail routes. Keep these account-scoped visits local.
    const directory = { ...snapshot, hosts: snapshot.hosts.map(host => host.section ? host : {
      ...host, section: 'hosts/local/' + JSON.stringify([snapshot.endpoint, snapshot.account, host.deviceId]),
    }) }
    if (JSON.stringify(directory) !== JSON.stringify(hostDirectory)) {
      directoryError = ''
      hostDirectory = directory
      const focused = document.activeElement?.dataset.hostDetails
      renderHostDirectory()
      if (focused) el('managed-host-overview').querySelector('[data-host-details="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true })
    }
  } catch (error) {
    if (request !== hostRequest || removeHostDialog.open || (addHostDialog.open && !invitePending)) return
    hostDirectory = null
    directoryError = error.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || '读取电脑列表失败。'
    renderHostDirectory()
  } finally {
    if (request === hostRequest) {
      hostsLoading = false
      el('recheck-host').disabled = el('refresh-hosts').disabled = false
      if (joiningComputer() && !hostDirectory) el('join-retry').hidden = false
    }
  }
  return sharing
}

el('refresh-hosts').onclick = el('recheck-host').onclick = () => run(refreshManagedHosts)
el('refresh-sharing').onclick = () => run(refreshSharing)
el('retry-sharing').onclick = () => run(async () => {
  if (sharingBusy || !sharingSnapshot?.target?.enabled) return
  sharingBusy = true
  el('retry-sharing').disabled = true
  el('retry-sharing').textContent = '正在重试…'
  try { await bridge.retryHost() }
  finally {
    sharingBusy = false
    el('retry-sharing').textContent = '重试连接'
    await refreshSharing()
  }
})
el('manage-lan').onclick = () => navigatePage('network')
el('host-create-address').onclick = el('connect-phone').onclick = () => navigatePage('hosts-setup')
el('join-manage').onclick = () => navigatePage('hosts')
el('join-back').onclick = () => {
  const target = sharingSnapshot?.target
  if (target?.online && target.enabled && sharingSnapshot.attached &&
      target.account === hostDirectory?.account && target.endpoint === hostDirectory.endpoint) {
    return openComputer(() => bridge.openThisComputer())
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
    sharingRequest++
    hostsLoading = false
    sharingSnapshot = undefined
    el('computer-sharing').hidden = el('computer-signin').hidden = true
    el('sharing-loading').hidden = false
    if (section === 'invite' || joining) {
      hostDirectory = null
      directoryError = ''
    }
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
    if (hostDetailsRoute) el('managed-host-properties').before(el('claude-desktop'))
    if (addHostDialog.open) addHostDialog.close()
    if (removeHostDialog.open) removeHostDialog.close()
  }
  renderHostDirectory()
  if (invitePending && !addHostDialog.open) {
    renderInvitation()
    el('host-advanced').open = false
    el('host-command').textContent = ''
    addHostDialog.showModal()
    el('invitation-body').scrollTop = 0
    el('dismiss-add-host').focus({ preventScroll: true })
  }
  if (hostDetailsRoute && hostDetailsRoute !== previous) el('host-back').focus({ preventScroll: true })
  if (!hostDetailsRoute && previous) {
    document.querySelector('main').scrollTop = hostListScroll
    const host = hostDirectory?.hosts.find(item => item.section === previous)
    const rowButton = host && el('managed-host-overview').querySelector('[data-host-details="' + CSS.escape(host.deviceId) + '"]')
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
el('add-host').onclick = () => {
  invitationScroll = document.querySelector('main').scrollTop
  navigatePage('invite')
}
function renderInvitation() {
  const issue = directoryError || (hostDirectory && !hostDirectory.account && '请先登录要添加电脑的账号。')
  const ready = !issue && hostDirectory?.account && sharingSnapshot
  el('invitation-guide').hidden = !ready
  el('invitation-status').textContent = issue || (ready ? '' : '正在核对登录地址和账号…')
  el('retry-invitation').hidden = !issue
  el('close-add-host').textContent = inviteFromHosts ? '返回电脑列表' : '返回工作区'
  if (issue) invitePending = false
  if (!ready) return
  invitePending = false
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
  if (inviteFromHosts && urls.length) el('close-add-host').textContent = '返回并刷新列表'
}
el('retry-invitation').onclick = () => {
  invitePending = true
  directoryError = ''
  hostDirectory = null
  sharingSnapshot = undefined
  renderInvitation()
  el('dismiss-add-host').focus()
  void run(refreshManagedHosts)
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
el('dismiss-add-host').onclick = el('close-add-host').onclick = () => addHostDialog.close()
addHostDialog.addEventListener('close', () => {
  if (currentSection !== 'invite' || addHostDialog.open) return
  if (inviteFromHosts) {
    // Closing a short-window dialog must not leave keyboard focus outside
    // the visible area, or steal focus later if the directory is slow.
    const directory = navigatePage('hosts')
    const heading = el('page-title')
    const trigger = el('add-host')
    const restore = () => {
      if (currentSection !== 'hosts' || !trigger.checkVisibility()) return
      document.querySelector('main').scrollTop = invitationScroll
      trigger.focus({ preventScroll: true })
      trigger.scrollIntoView({ block: 'nearest' })
    }
    if (trigger.checkVisibility()) restore()
    else heading.focus()
    void directory.then(() => {
      if (currentSection !== 'hosts') return
      if (document.activeElement === heading) restore()
      else if (document.activeElement === trigger) trigger.scrollIntoView({ block: 'nearest' })
    })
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
