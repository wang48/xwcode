const bridge=window.desktopShell
const el=id=>document.getElementById(id)
// Compare with the fields as loaded, including the selected network default. Never
// keep a second copy of a password, or reset an edit on a background refresh.
function networkSelection() {
  return [el('enabled').checked, el('address').value, el('port').value, el('shared-codex').checked]
}
let savedSelection
let automaticTerminal = false
let terminalEdited = false
function hasNetworkChanges() {
  return savedSelection && (networkSelection().some((value, index) => value !== savedSelection[index]) ||
    (!el('account-editor').hidden && el('new-account').value !== el('account').value) || el('new-password').value !== '')
}
function updateSaveRow() {
  if (!savedSelection) return
  const changed = hasNetworkChanges()
  el('save-row').hidden = el('address-intro').hidden && !changed
  el('reset-changes').hidden = !changed
  const running = el('server-switch').checked
  el('restart-effect').hidden = !running
  el('server-switch').disabled = switchingService || (!running && changed)
  el('service-effect').textContent = running ? '关闭后，使用此地址的设备都会断开。'
    : changed ? '请保存更改后启动，或还原设置。' : '开启后可用原账号和密码登录。'
}
let switchingService = false
const networkPanel = document.querySelector('[data-panel=network]')
networkPanel.addEventListener('input', event => {
  if (event.target.id !== 'server-switch') updateSaveRow()
})
el('reset-changes').onclick = () => {
  const [enabled, address, port, shared] = savedSelection
  el('enabled').checked = enabled
  el('access-effect').hidden = !enabled
  el('address').value = address
  el('port').value = port
  el('shared-codex').checked = shared
  terminalEdited = false
  showAccountEditor(false)
  showPasswordEditor(false)
  hidePassword()
  el('page-title').focus()
}
function showAccountEditor(open) {
  const wasOpen = !el('account-editor').hidden
  el('account-editor').hidden = !open
  el('change-account').setAttribute('aria-expanded', String(open))
  if (!open) el('new-account').value = ''
  else if (!wasOpen) el('new-account').value = el('account').value
  updateSaveRow()
  if (open) {
    el('new-account').focus()
    el('new-account').select()
  }
}
el('change-account').onclick = () => showAccountEditor(true)
el('cancel-account').onclick = () => { showAccountEditor(false); el('change-account').focus() }
el('new-account').onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); el('save').click() }
}
function showPasswordEditor(open) {
  el('password-editor').hidden = !open
  el('change-password').setAttribute('aria-expanded', String(open))
  if (open) el('new-password').focus()
  else {
    el('new-password').value = ''
    el('new-password').setCustomValidity('')
    updateSaveRow()
  }
}
el('change-password').onclick = () => showPasswordEditor(true)
el('cancel-password').onclick = () => { showPasswordEditor(false); el('change-password').focus() }
el('new-password').oninput = () => el('new-password').setCustomValidity('')
el('new-password').onkeydown = event => {
  if (event.key !== 'Enter' || event.isComposing) return
  event.preventDefault()
  el('save').click()
}
el('setup-guide').onclick=()=>run(()=>bridge.openSetupGuide())
el('new-password').placeholder='留空自动生成或沿用已有密码'
el('enabled').onchange = () => {
  el('network-options').open = el('enabled').checked
  el('access-effect').hidden = !el('enabled').checked
  if (automaticTerminal && !terminalEdited) el('shared-codex').checked = !el('enabled').checked
  updateSaveRow()
}
el('shared-codex').onchange = () => {
  terminalEdited = el('shared-codex').checked !== (automaticTerminal ? !el('enabled').checked : savedSelection?.[3])
  updateSaveRow()
}
function renderCodexTerminal(info) {
  const active = info.sharedCodexPairing === 'active'
  const terminal = el('shared-codex')
  terminal.disabled = Boolean(info.externalCodex || active)
  automaticTerminal = Boolean(info.sharedCodexAutomatic && info.localHost && !info.externalCodex)
  // Discard a stale switch when a remote Host takes ownership, but leave
  // other network drafts untouched. An automatic choice follows the LAN draft.
  if (terminal.disabled) terminalEdited = false
  if (!terminalEdited) {
    const saved = Boolean(info.network.sharedCodex || info.externalCodex)
    savedSelection[3] = saved
    terminal.checked = automaticTerminal ? !el('enabled').checked : saved
  }
  const help = info.externalCodex ? '由启动时的环境变量指定。'
    : info.codexCopyFailed ? '无法准备 Codex 运行文件，请检查安装和磁盘空间，再到「应用与维护」点「重试启动」。'
    : active ? '正在远程共享。请先在「我的电脑」中停止共享，再修改终端连接。'
    : info.sharedCodexPairing === 'paused' ? '已停止远程共享。保存的终端设置将在恢复共享时生效。'
    : info.sharedCodexUnavailable ? '本机终端暂不可用，仍可打开普通 Codex 会话。'
    : info.sharedCodexAutomatic ? '仅本机使用时默认开启。对外共享时需单独启用。'
    : '与本机命令行使用同一会话服务，关闭后仍可使用普通 Codex 会话。'
  el('shared-help').hidden = false
  if (el('shared-help').textContent !== help) el('shared-help').textContent = help
}
function networkValues() {
  const editingAccount = !el('account-editor').hidden
  if (editingAccount && !el('new-account').validity.valid) el('login-info').open = true
  if (editingAccount && !el('new-account').reportValidity()) return
  const password = el('new-password')
  password.setCustomValidity(password.value && password.value.length < 12 ? '请至少输入 12 个字符' : '')
  if (!password.validity.valid) el('login-info').open = true
  if (!el('port').validity.valid) el('network-options').open = true
  if (!password.reportValidity() || !el('port').reportValidity()) return
  const shared = el('shared-codex')
  const changed = !shared.disabled && terminalEdited
  return { ...(editingAccount && {account: el('new-account').value}), password: password.value, enabled: el('enabled').checked,
    ...(changed && { sharedCodex: shared.checked }), address: el('address').value, port: Number(el('port').value) }
}
el('server-switch').onchange=()=>run(async()=>{
  const control=el('server-switch')
  const starting = control.checked
  control.checked = !starting
  // The switch controls the saved service. Apply drafts only via the explicit Save action.
  switchingService = true
  networkPanel.inert = true
  hidePassword()
  updateSaveRow()
  try { await bridge.toggleServer(starting) }
  finally {
    switchingService = false
    networkPanel.inert = false
    updateSaveRow()
    await refresh()
  }
})
let noticeTimer
function notice(text = '', kind = 'info') {
  const message = el('message')
  clearTimeout(noticeTimer)
  message.dataset.kind = kind
  if (message.textContent !== text) message.textContent = text
  if (text && kind === 'info') noticeTimer = setTimeout(() => notice(), text.length > 20 ? 6000 : 3200)
}
async function run(action) {
  try { notice(); await action() }
  catch (error) {
    notice(error.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || '操作失败，请重试。', 'error')
  }
}
let initialized = false
let listedAddresses
let pollInFlight = false
const categoryButtons = [...document.querySelectorAll('[data-page]')]
const panels = [...document.querySelectorAll('[data-panel]')]
const searchField = el('settings-search')
const backButton = el('section-back')
const sectionLinks = [...document.querySelectorAll('[data-panel] [data-destination]')]
// Index labels before the bridge supplies account, address and device values.
const searchIndex = new Map(panels.map(panel => {
  const page = panel.dataset.panel
  const button = categoryButtons.find(item => item.dataset.page === page)
  const title = panel.dataset.title || button?.textContent.trim() || ''
  const terms = [title, button?.dataset.keywords, panel.dataset.keywords, page === 'setup' ? '' : panel.textContent]
  const fields = [...panel.querySelectorAll('.setting-row, h3, summary, .navigation-row, .section-heading button, .actions > button')]
    .filter(node => node.dataset.keywords || !node.closest('[hidden]:not([data-panel])'))
    .concat([...document.querySelectorAll(`[data-search-page="${page}"] > button`)])
    .map(node => {
      const label = node.ariaLabel || (node.querySelector('strong, label[for]') || node).textContent.trim()
      const text = [label, node.textContent, node.dataset.keywords].join(' ').toLowerCase()
      terms.push(text)
      return { node, label, text }
    })
  return [page, { title, fields, text: terms.filter(Boolean).join(' ').toLowerCase() }]
}))
const searchTargets = new Map()
function filterCategories() {
  const query = searchField.value.trim().toLowerCase()
  searchTargets.clear()
  for (const button of categoryButtons) {
    const page = button.dataset.page
    const child = query && panels.find(panel => panel.dataset.parent === page && searchIndex.get(panel.dataset.panel).text.includes(query))
    const matchesPage = searchIndex.get(page).text.includes(query)
    button.hidden = !matchesPage && !child
    button.dataset.destination = child && (!matchesPage || child.dataset.title === query) ? child.dataset.panel : page
    delete button.dataset.match
    if (!query || button.hidden) continue
    const { title, fields } = searchIndex.get(button.dataset.destination)
    const field = !title.toLowerCase().includes(query) && (
      fields.find(item => item.label.toLowerCase().includes(query)) || fields.find(item => item.text.includes(query)))
    if (field) searchTargets.set(button, field.node)
    if (field || button.dataset.destination !== page) button.dataset.match = field?.label || title
  }
  for (const group of el('categories').children) group.hidden = !group.querySelector('button:not([hidden])')
  el('no-results').hidden = categoryButtons.some(button => !button.hidden)
}
searchField.oninput = filterCategories
document.querySelector('.settings-sidebar').addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
  const results = categoryButtons.filter(button => !button.hidden)
  if (event.target === searchField && event.key === 'Enter') {
    event.preventDefault()
    if (searchField.value.trim() && !event.repeat) results[0]?.click()
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const items = [searchField, ...results]
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(items.indexOf(event.target) + step + items.length) % items.length].focus()
  }
})
// Keep the entry point in the route. Forward may recreate the entire settings view.
const computerPages = new Map([
  ['hosts-setup', { panel: 'setup', trigger: 'host-create-address' }],
  ['invite-setup', { panel: 'setup', parent: 'invite' }],
  ['hosts-join', { panel: 'hosts', trigger: 'share-computer', title: '允许其他设备访问这台电脑' }],
  ['add-computer', { panel: 'endpoints', trigger: 'host-server-login', title: '通过已有账号共享' }],
  ['use-computer', { panel: 'endpoints', trigger: 'manage-endpoints', title: '从这台电脑连接其他设备' }],
])
let pageSelected = false
let currentSection
function selectPage(section) {
  const previous = currentSection
  currentSection = section
  const child = computerPages.get(section)
  const guided = section === 'setup' || section === 'join'
  root.toggleAttribute('data-computer-flow', guided)
  const requested = isHostDetailsRoute(section) || section === 'join' || section === 'invite' ? 'hosts' : child?.panel || section
  const selectedPanel = panels.find(panel => panel.dataset.panel === requested) ?? panels[0]
  const page = selectedPanel.dataset.panel
  const category = selectedPanel.dataset.parent || page
  el('settings-page-header').hidden = guided || isHostDetailsRoute(section)
  el('computer-actions').hidden = page !== 'hosts' || joiningComputer()
  el('address-next').hidden = page !== 'network' || !el('server-switch').checked
  backButton.hidden = guided || (page === category && !child)
  if (!backButton.hidden) {
    const label = child?.parent === 'invite' ? '返回添加另一台电脑' : '返回' + searchIndex.get(category).title
    backButton.title = label
    backButton.setAttribute('aria-label', label)
  }
  notice()
  if (page === 'about' && !el('about-version').textContent) void run(async () => {
    const info = await bridge.getAboutInfo()
    el('about-version').textContent = 'v' + info.version
    el('about-license-text').textContent = info.license
  })
  if (page !== 'network') hidePassword()
  pageSelected = true
  if (page === 'network') el('rail-network').setAttribute('aria-current', 'page')
  else el('rail-network').removeAttribute('aria-current')
  searchField.value = ''
  filterCategories()
  if (page !== 'pairing') stopScanner()
  panels.forEach(panel => { panel.hidden = panel !== selectedPanel })
  document.querySelector('main').scrollTop = 0
  categoryButtons.forEach(button => {
    if (button.dataset.page === category) {
      button.setAttribute('aria-current','page')
      if (section !== previous || page !== 'setup') el('page-title').textContent = child?.title || selectedPanel.dataset.title || button.textContent
    } else button.removeAttribute('aria-current')
  })
  if (page === 'clients') void refreshClients()
  if (connectingPage && connectingPage.section !== section) {
    setConnecting(null)
    if (el('switch-draft-confirmation').open) el('switch-draft-confirmation').close('keep')
  }
  if (page === 'endpoints') {
    el('endpoint-hint').hidden = !child
    el('endpoint-hint').textContent = section === 'add-computer' ? '登录后，确认允许远程访问才会共享这台电脑。'
      : section === 'use-computer' ? '登录后可以使用其他电脑，不会共享这台电脑。' : ''
    if (previous !== section) {
      el('endpoint-url').value = ''
      setConnecting(null)
      if (child) {
        const target = matchMedia('(pointer: coarse)').matches ? el('page-title') : el('endpoint-url')
        target.focus({ preventScroll: true })
      }
      void run(refreshEndpoints)
    }
  }
  computerSetup.select(page, previous)
  const directory = page === 'hosts' ? selectHostManagement(section, previous) : resetHostManagement()
  if (section === 'hosts') {
    const trigger = computerPages.get(previous)?.trigger || (previous === 'endpoints' && 'manage-endpoints')
    if (trigger) void restoreComputerFocus(trigger, directory)
  }
  return directory
}
async function restoreComputerFocus(trigger, directory) {
  const heading = el('page-title')
  heading.focus({ preventScroll: true })
  await directory
  if (currentSection !== 'hosts' || document.activeElement !== heading) return
  const link = trigger === 'host-create-address' && el('connect-phone').checkVisibility() ? el('connect-phone') : el(trigger)
  if (link.checkVisibility() && !link.disabled) link.focus()
}
function setComputerBusy(busy) {
  backButton.disabled = busy
  document.querySelector('.settings-sidebar').inert = busy
}
function navigatePage(page) {
  // The following sharing request must use the destination's authorization scope.
  settingsView?.selectSection(page)
  const directory = selectPage(page)
  if (page === 'pairing') void run(refresh)
  return directory
}
categoryButtons.forEach(button => button.onclick = async () => {
  const target = searchTargets.get(button)
  const searching = Boolean(searchField.value.trim())
  const destination = button.dataset.destination || button.dataset.page
  const directory = navigatePage(destination === 'setup' ? 'hosts-setup' : destination)
  if (!searching) return
  const details = target?.closest('details')
  if (details) details.open = true
  const heading = el('page-title')
  if (directory && target && (!target.checkVisibility() || target.disabled)) {
    // The signed-in directory determines which computer actions are available.
    heading.focus()
    await directory
    if (currentSection !== 'hosts' || document.activeElement !== heading) return
  }
  const row = target?.checkVisibility() && !target.disabled ? target : heading
  const control = row.querySelector('input:enabled, select:enabled, button:enabled') || row
  if (!control.matches('input, select, summary, button:enabled')) control.tabIndex = -1
  control.focus({ preventScroll: true })
  row.scrollIntoView({ block: 'center' })
})
for (const link of sectionLinks) {
  link.onclick = () => {
    const destination = link.dataset.destination
    navigatePage(destination)
    if (!computerPages.has(destination)) backButton.focus()
  }
}
backButton.onclick = () => {
  const panel = panels.find(item => !item.hidden)
  const parent = computerPages.get(currentSection)?.parent || panel.dataset.parent || 'hosts'
  const link = sectionLinks.find(item => item.dataset.destination === panel.dataset.panel)
  navigatePage(parent)
  if (parent !== 'hosts') link?.focus()
}
el('rail-service-info').addEventListener('beforetoggle', event => {
  if (event.newState === 'open') void poll()
})
el('rail-service-settings').onclick = () => {
  el('rail-service-info').hidePopover()
  navigatePage('network')
}
function indicator(id, value, empty) {
  const node = el(id)
  node.textContent = value === null ? empty : value ? '可访问' : '无法访问'
  node.dataset.state = value === null ? 'idle' : value ? 'online' : 'error'
}
const clientTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' })
const platformNames = { windows: 'Windows', win32: 'Windows', macos: 'macOS', darwin: 'macOS', ios: 'iOS', android: 'Android', linux: 'Linux', web: 'Web' }
function clientRow(device, online) {
  const row = document.createElement('li')
  const identity = document.createElement('div')
  const name = document.createElement('strong')
  name.textContent = device.name || '未命名客户端'
  const detail = document.createElement('small')
  const platform = platformNames[String(device.platform).toLowerCase()] || device.platform
  detail.textContent = [platform, device.deviceId.slice(-6)].filter(Boolean).join(' · ')
  detail.title = device.deviceId
  identity.append(name, detail)
  const activity = document.createElement('div')
  const status = document.createElement('span')
  status.className = 'status'
  status.dataset.state = online || device.kind === 'connected' ? 'online' : 'idle'
  status.textContent = online ? '在线' : device.kind === 'connected' ? '已连接' : '已断开'
  activity.append(status)
  const at = online ? device.lastSeenAt : device.at
  if (at) {
    const time = document.createElement('time')
    const date = new Date(at)
    time.dateTime = date.toISOString()
    time.textContent = clientTime.format(date)
    if (online) time.title = '本次连接时间'
    activity.append(time)
  }
  row.append(identity, activity)
  return row
}
let clientsLoading = false
async function refreshClients() {
  if (clientsLoading || document.querySelector('[data-panel=clients]').hidden) return
  clientsLoading = true
  const button = el('refresh-clients')
  button.disabled = true
  try {
    const { online, history } = await bridge.getClientConnections()
    el('online-clients').replaceChildren(...online.map(device => clientRow(device, true)))
    el('client-history').replaceChildren(...history.map(device => clientRow(device, false)))
    el('online-count').textContent = String(online.length)
    el('online-empty').textContent = online.length ? '' : '暂无在线设备'
    el('history-empty').textContent = history.length ? '' : '暂无连接记录'
  } catch (error) {
    el('online-clients').replaceChildren()
    el('client-history').replaceChildren()
    el('online-count').textContent = ''
    const needsRestart = !bridge.getClientConnections || /No handler registered/i.test(error.message)
    el('online-empty').textContent = needsRestart ? '请重启 XW Code 后查看。' : '读取失败，请刷新重试。'
    el('history-empty').textContent = ''
  } finally {
    button.disabled = false
    clientsLoading = false
  }
}
let refreshRequest = 0
let savingNetwork = false
function refreshSaveLabel() {
  const firstSetup = !el('address-intro').hidden
  el('save').textContent = savingNetwork ? firstSetup ? '正在创建…' : '正在保存并重启服务…'
    : firstSetup ? '创建登录地址' : el('server-switch').checked ? '保存并重启服务' : '保存并启动服务'
}
async function refresh() {
  const request = ++refreshRequest
  const [info, health] = await Promise.all([bridge.getServerInfo(), bridge.serviceHealth()])
  if (request !== refreshRequest) return
  const ready = info.phase === 'ready'
  const firstSetup = !ready && !info.passwordSet
  updateComputerService(info, health)
  if (!initialized || el('address-intro').hidden === firstSetup) {
    el('address-intro').hidden = !firstSetup
    el('address-service').hidden = firstSetup
    el('login-info').open = !firstSetup
    el('login-summary').textContent = firstSetup ? '自定义账号和密码' : '登录信息'
  }
  el('server-switch').checked = ready
  el('address-next').hidden = !ready || currentSection !== 'network'
  el('address-guidance').hidden = !ready || !info.network.enabled
  el('host-create-label').textContent = ready ? '连接手机和其他设备' : firstSetup ? '自建登录地址' : '管理本机登录地址'
  el('host-create-hint').textContent = firstSetup ? '创建账号，让其他设备访问本机会话' : '查看连接方式和网络范围'
  el('new-password').placeholder = info.passwordSet ? '留空沿用已有密码' : '留空自动生成随机密码'
  el('copy-password').disabled = !info.passwordSet
  el('reveal').disabled = !info.passwordSet
  el('change-password').textContent = info.passwordSet ? '修改' : '设置'
  el('password').placeholder = info.passwordSet ? '密码已隐藏' : '启动服务后生成密码'
  for (const id of ['console','restart']) el(id).disabled = !ready
  el('retry-host').disabled = !(info.hostEnabled ?? ready)
  refreshSaveLabel()
  updateUrlOptions(el('url'), info.urls, ready ? '当前监听地址不可用' : '启动后显示')
  document.querySelector('[data-copy=url]').disabled = !el('url').value
  el('url-label').textContent = info.instanceKind === 'preview' ? '预览版登录地址' : '登录地址'
  el('terminal-row').hidden = !info.sharedTerminal
  el('copy-terminal').onclick = () => run(() => copy(info.sharedTerminal))
  if (!info.passwordSet || el('account').value !== info.account) hidePassword()
  el('account').value = info.account
  el('account').title = el('account').value
  const hostState = info.localHostStatus || info.hostStatus
  el('host-health').textContent = hostServiceNames[hostState] || '状态待确认'
  el('host-update').hidden = !(info.updatePending || info.codexCopyFailed)
  el('host-update').textContent = info.codexCopyFailed
    ? '无法准备 Codex 运行文件，请检查安装和磁盘空间。等任务结束后重试。'
    : '更新已就绪，请等任务结束后再重启。'
  el('retry-host').textContent = info.updatePending ? '重启会话服务' : '重试启动'
  el('host-health').dataset.state = hostState === 'ready' ? 'online' : hostState === 'error' ? 'error' : 'idle'
  renderDsh(info)
  indicator('web-health', health.web, '未启动')
  indicator('server-health', health.server, '未启动')
  const localState = health.localServer ?? (health.server === true ? 'online' : health.server === false ? 'error' : 'stopped')
  const serverLabels = { online: '已启动', stopped: '未启动', starting: '正在启动', error: '异常' }
  const serviceButton = el('rail-network')
  serviceButton.hidden = localState === 'stopped' || Boolean(info.network.privateWorkspace)
  serviceButton.dataset.state = localState
  serviceButton.title = '自建服务' + serverLabels[localState]
  serviceButton.setAttribute('aria-label', serviceButton.title + '，查看状态')
  if (!settingsView?.embedded) {
    el('rail-service-status').dataset.state = localState
    el('rail-service-status').textContent = serverLabels[localState]
    el('rail-service-web').textContent = el('web-health').textContent
    el('rail-service-host').textContent = el('host-health').textContent
    const addresses = ready && health.web && localState === 'online' ? info.urls : []
    el('rail-service-urls').hidden = !addresses.length
    el('rail-service-address').textContent = addresses.join('\n')
  }
  if (localState === 'starting') el('server-health').textContent = '正在启动'
  indicator('connection-health', health.connection, '尚未登录')
  el('connection-target').textContent = health.target || ''
  el('connection-target').hidden = !health.target
  const addressList = JSON.stringify(info.addresses)
  if (listedAddresses !== addressList) {
    const selected = listedAddresses === undefined ? info.network.address : el('address').value
    const options = [new Option('所有本机 IPv4 地址', '0.0.0.0'), ...info.addresses.map(address => new Option(address, address))]
    for (const address of [selected, initialized && savedSelection[1]]) {
      if (!address || options.some(option => option.value === address)) continue
      const missing = new Option(address + '（当前不可用）', address)
      missing.disabled = true
      options.push(missing)
    }
    el('address').replaceChildren(...options)
    el('address').value = selected || info.addresses[0] || '0.0.0.0'
    listedAddresses = addressList
  }
  if (!initialized) {
    if (!pageSelected) selectPage(health.section)
    el('save').disabled = false
    el('port').value = info.network.port
    el('enabled').checked = info.network.enabled
    el('access-effect').hidden = !info.network.enabled
    savedSelection = networkSelection()
    initialized = true
  }
  renderCodexTerminal(info)
  updateSaveRow()
  if (!document.querySelector('[data-panel=pairing]').hidden) await renderShare(info)
  if (info.error) notice(info.error, 'service-error')
  else if (el('message').dataset.kind === 'service-error') notice()
}
function updateUrlOptions(select, urls, placeholder) {
  const values = urls.length ? urls : ['']
  if (select.length === values.length && values.every((value, index) =>
    select.options[index].value === value && select.options[index].text === (value || placeholder))) return
  const previous = select.value
  select.replaceChildren(...values.map(value => new Option(value || placeholder, value)))
  if (values.includes(previous)) select.value = previous
}
async function copy(value) {
  await bridge.copyText(value)
  notice('已复制')
}
document.querySelectorAll('[data-copy]').forEach(button=>button.onclick=()=>run(()=>copy(el(button.dataset.copy).value)))
let passwordRequest = 0
let passwordTimer
function hidePassword() {
  passwordRequest++
  clearTimeout(passwordTimer)
  el('password').value=''
  el('password').type='password'
  el('reveal').textContent='显示'
  el('reveal').setAttribute('aria-label','显示登录密码')
  el('reveal').setAttribute('aria-pressed','false')
}
window.addEventListener('blur', hidePassword)
document.addEventListener('visibilitychange', () => { if (document.hidden) hidePassword() })
el('login-info').addEventListener('toggle', () => { if (!el('login-info').open) hidePassword() })
el('reveal').onclick=()=>run(async()=>{
  if(el('password').type==='text') { hidePassword(); return }
  const request = ++passwordRequest
  const password = await bridge.getServerPassword()
  if (request !== passwordRequest || document.hidden || currentSection !== 'network' || !el('login-info').open) return
  passwordTimer = setTimeout(hidePassword, 30000)
  el('password').value=password
  el('password').type='text'
  el('reveal').textContent='隐藏'
  el('reveal').setAttribute('aria-label','隐藏登录密码')
  el('reveal').setAttribute('aria-pressed','true')
})
el('copy-password').onclick=()=>run(async()=>copy(await bridge.getServerPassword()))
el('save').onclick = () => run(async () => {
  updateSaveRow()
  if (el('save-row').hidden || switchingService || savingNetwork) return
  const values = networkValues()
  if (!values) return
  const creating = !el('address-intro').hidden
  hidePassword()
  networkPanel.inert = true
  el('save').disabled = true
  savingNetwork = true
  refreshSaveLabel()
  try {
    const selected = networkSelection()
    await bridge.configureServer(values)
    terminalEdited = false
    savedSelection = selected
    showAccountEditor(false)
    showPasswordEditor(false)
    await refresh()
    if (creating) document.querySelector('main').scrollTop = 0
    notice(creating ? '登录地址已创建' : values.account ? '登录信息已保存' : values.password ? '密码已更新' : '设置已保存')
  } finally {
    networkPanel.inert = false
    savingNetwork = false
    refreshSaveLabel()
    el('save').disabled = false
  }
})
function action(id, handler) {
  const button = el(id)
  button.onclick = () => run(async () => {
    button.disabled = true
    try { await handler() } finally { button.disabled = false }
  })
}
async function openPath(open) {
  const error = await open()
  if (error) throw new Error(error)
}
let connectingPage
function setConnecting(page) {
  connectingPage = page
  const busy = !!page
  el('endpoint-url').disabled = busy
  el('endpoint-list').inert = busy
  el('endpoint-submit').disabled = busy
  el('endpoint-submit').textContent = busy ? '正在连接…' : currentSection === 'endpoints' ? '连接并保存' : '下一步'
}
async function connectEndpoint(address) {
  if (connectingPage) return
  const page = { section: currentSection }
  setConnecting(page)
  try {
    const result = await bridge.connectAddress(address)
    if (connectingPage !== page || !result?.needsDraftConfirmation) return
    const dialog = el('switch-draft-confirmation')
    dialog.returnValue = ''
    const decision = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }))
    dialog.showModal()
    if (await decision === 'discard' && connectingPage === page) await bridge.connectAddress(address, true)
  } catch (error) {
    if (connectingPage === page) notice(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error')
  } finally {
    if (connectingPage === page) setConnecting(null)
  }
}
function endpointAction(label, handler) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.onclick = () => run(handler)
  return button
}
let endpointRequest = 0
async function refreshEndpoints() {
  const request = ++endpointRequest
  const section = currentSection
  const adding = section === 'add-computer'
  el('endpoint-list').replaceChildren()
  el('saved-endpoints').hidden = el('no-endpoints').hidden = true
  const isCurrent = () => request === endpointRequest && currentSection === section
  const endpoints = await bridge.getServerEndpoints().catch(error => {
    if (isCurrent()) throw error
  })
  if (!isCurrent()) return
  const { current, local, saved } = endpoints
  const origins = [...new Set([current, local, ...saved].filter(origin => origin && (!adding || origin !== local)))]
  const rows = origins.map(origin => {
    const row = document.createElement('div')
    row.className = 'setting-row endpoint-row'
    const name = document.createElement('div')
    const address = document.createElement('strong')
    address.textContent = origin
    name.append(address)
    const labels = [section === 'endpoints' && current === origin && '使用中', local === origin && '自建服务'].filter(Boolean)
    if (labels.length) {
      const info = document.createElement('p')
      info.textContent = labels.join(' · ')
      name.append(info)
    }
    const actions = document.createElement('div')
    actions.className = 'actions'
    if (origin !== current || adding || section === 'use-computer') {
      actions.append(endpointAction('连接', () => connectEndpoint(origin)))
    }
    if (saved.includes(origin)) actions.append(endpointAction('从列表移除', async () => {
      await bridge.forgetServerEndpoint(origin)
      if (isCurrent()) await refreshEndpoints()
    }))
    row.append(name, actions)
    return row
  })
  el('endpoint-list').replaceChildren(...rows)
  el('saved-endpoints').hidden = !rows.length
  el('no-endpoints').hidden = rows.length > 0
}
el('endpoint-form').onsubmit = event => {
  event.preventDefault()
  void run(() => connectEndpoint(el('endpoint-url').value.trim()))
}
action('refresh', refresh)
action('open-update', () => bridge.openUpdateRelease())
el('address-guidance').onclick = () => navigatePage('pairing')
el('refresh-clients').onclick = refreshClients
action('retry-host', async () => { await bridge.retryHost(); await refresh() })
action('host-log', () => openPath(bridge.openHostLog))
action('host-process-log', () => openPath(bridge.openHostProcessLog))
action('logs', () => openPath(bridge.openLogsFolder))
action('data', () => openPath(bridge.openDataFolder))
action('restart', async () => { await bridge.restartServices(); await refresh() })
el('remote').onclick = () => navigatePage('endpoints')
action('console', bridge.openConsole)
action('address-open', bridge.openConsole)
action('home', bridge.returnHome)
action('show-main', bridge.showMainWindow)
action('return-home', bridge.returnHome)
el('pair-network').onclick = () => {
  navigatePage('network')
  if (el('share-url').value) {
    el('login-info').open = true
    el('login-summary').focus()
  } else el('enabled').focus()
}
bridge.onSettingsSection(page => { selectPage(page); void run(refresh) })
action('quit', () => { if (confirm('退出 XW Code？已连接的设备将断开。')) return bridge.quitApp() })
async function poll() {
  if (pollInFlight || document.hidden || switchingService || (initialized && el('save').disabled)) return
  pollInFlight = true
  try { await Promise.all([refresh(), refreshClients(), refreshManagedHosts(), computerSetup.read()]) }
  catch (error) { notice(error.message, 'error') }
  finally { pollInFlight = false }
}
