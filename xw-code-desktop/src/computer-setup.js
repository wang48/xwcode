// Only loaded by the local settings document. The workspace never receives credentials.
const computerSetup = (() => {
  const panel = document.querySelector('[data-panel=setup]')
  const shared = el('setup-shared')
  const network = el('setup-interface')
  const save = el('setup-save')
  let title = el('setup-title')
  const intro = el('setup-intro')
  const secret = el('setup-secret')
  const reveal = el('setup-reveal')
  const url = el('setup-url')
  const qr = el('setup-qr')
  let info, editing, invitation, fromHosts, qrKey, hideTimer
  let generation = 0
  let reading = 0
  let secretRequest = 0
  let saving = false

  function conceal() {
    secretRequest++
    clearTimeout(hideTimer)
    secret.textContent = '••••••••'
    reveal.textContent = '显示密码'
    reveal.setAttribute('aria-pressed', 'false')
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) conceal() })
  window.addEventListener('blur', conceal)
  reveal.onclick = () => run(async () => {
    if (reveal.getAttribute('aria-pressed') === 'true') return conceal()
    const request = ++secretRequest
    const value = await bridge.getServerPassword()
    if (request !== secretRequest || panel.hidden || el('setup-result').hidden || document.hidden) return
    secret.textContent = value
    reveal.setAttribute('aria-pressed', 'true')
    reveal.textContent = '隐藏密码'
    hideTimer = setTimeout(conceal, 30000)
  })
  function clearQr() {
    qrKey = undefined
    qr.hidden = true
    qr.removeAttribute('src')
  }
  async function showQr() {
    const address = url.value
    const key = JSON.stringify([generation, address, info.account])
    if (!address || invitation) return clearQr()
    if (qrKey === key) return
    clearQr()
    qrKey = key
    try {
      const image = await bridge.pairingQr(address)
      if (key !== qrKey) return
      if (image?.address !== address) throw new Error()
      qr.src = image.image
      qr.hidden = false
    } catch {
      if (key !== qrKey) return
      clearQr()
      el('setup-error').textContent = '暂时无法生成二维码，请在手机浏览器中输入下方登录地址。'
    }
  }
  url.onchange = () => { el('setup-error').textContent = ''; void showQr() }
  el('setup-copy-url').onclick = () => run(() => url.value && copy(url.value))
  el('setup-copy-account').onclick = () => run(() => copy(info.account))

  function updateOptions() {
    const ready = info.phase === 'ready'
    const first = !info.passwordSet && !ready
    const original = info.network.enabled && !ready
    const addresses = info.setupAddresses ?? []
    const options = original ? addresses.filter(ip => ip === info.network.address) : addresses
    const selected = network.value
    const available = options.length > 0
    const needsChoice = options.length > 1 || (selected && !options.includes(selected))
    if (network.dataset.options !== JSON.stringify(options)) {
      network.dataset.options = JSON.stringify(options)
      network.replaceChildren(...(needsChoice ? [new Option('选择要使用的网络', '')] : []), ...options.map(ip => {
        const [, second] = ip.split('.').map(Number)
        const sharedRange = ip.startsWith('100.') && second >= 64 && second < 128
        return new Option((sharedRange ? '共享地址段，请核对 Tailscale IP' : '局域网') + '  ' + ip, ip)
      }))
      if (options.includes(selected)) network.value = selected
    }
    title.textContent = first ? '设置第一台电脑' : ready ? '连接手机和其他电脑' : '重新开启登录地址'
    intro.textContent = first ? '确认后自动创建登录地址、账号和密码。要允许其他设备访问，请选择「连接手机和其他电脑」。'
      : ready ? '同一账号的设备将能查看本机会话、发送消息和执行任务。'
      : original ? '沿用原账号和密码，允许其他设备从原网络登录。' : '沿用原账号和密码，仅本机可用。'
    panel.querySelector('fieldset').hidden = !first
    if (!first) shared.checked = ready || original
    el('setup-network').hidden = !shared.checked
    network.hidden = !available
    network.disabled = original || saving
    el('setup-trust').hidden = !available
    el('setup-unavailable').hidden = available
    el('setup-unavailable').textContent = original
      ? '原网络不可用，请在「高级设置」核对监听地址。'
      : '未找到内网地址，请连接 Wi-Fi 或 Tailscale。'
    el('setup-restart-note').hidden = !ready
    save.disabled = saving || info.phase === 'starting' || (shared.checked && !options.includes(network.value))
    save.textContent = saving || info.phase === 'starting' ? '正在设置…' : ready ? '允许其他设备登录并重启' : !first ? '重新开启登录地址' : shared.checked ? '创建账号并允许其他设备登录' : '完成设置'
    el('setup-back').hidden = fromHosts
    el('setup-back').textContent = ready ? '返回' : '取消'
  }
  network.onchange = shared.onchange = el('setup-local').onchange = updateOptions

  function renderResult() {
    const urls = info.network.enabled ? info.urls.filter(item => info.setupAddresses?.includes(new URL(item).hostname)) : []
    const online = info.localHost && info.hostOnline
    const failed = ['error', 'disabled', 'missing', 'stopped'].includes(info.hostStatus)
    const host = el('setup-host-status')
    host.dataset.state = online ? 'online' : failed || !info.localHost ? 'error' : 'idle'
    host.textContent = !info.localHost ? '这台电脑有其他共享设置，请到「我的电脑」查看。'
      : online ? `${info.computer} 已上线`
      : info.hostStatus === 'disabled' ? '这台电脑的会话服务已停用，只能使用其他在线电脑。'
      : info.hostStatus === 'missing' ? '这台电脑缺少会话服务，请安装完整的 XW Code 桌面版。'
      : failed ? '这台电脑还没有上线，请检查网络后重试。' : `正在等待 ${info.computer} 上线…`
    el('setup-retry').hidden = !info.localHost || online || !info.hostEnabled || !['error', 'stopped'].includes(info.hostStatus)
    title.textContent = urls.length ? invitation ? '添加另一台电脑' : '用手机扫码登录' : '登录地址已开启'
    intro.textContent = urls.length ? invitation ? '' : '二维码只含地址和账号，不含密码。'
      : info.network.enabled ? '暂无可用的内网地址，请检查网络或高级设置。' : '仅本机可用。可在「我的电脑」连接手机。'
    el('setup-share').hidden = el('setup-address-row').hidden = !urls.length
    el('setup-invite-steps').hidden = !invitation
    el('setup-phone-steps').hidden = invitation
    el('setup-enable').hidden = info.network.enabled
    el('setup-email').textContent = info.account
    el('setup-open').textContent = fromHosts ? '完成' : '进入工作区'
    el('setup-back').hidden = true
    updateUrlOptions(url, urls, '')
    void showQr()
  }
  function render(next) {
    if (info && (info.account !== next.account || info.url !== next.url)) conceal()
    info = next
    const choices = info.phase !== 'ready' || editing
    el('setup-choices').hidden = !choices
    el('setup-result').hidden = choices
    panel.classList.toggle('show-pairing', !choices && info.network.enabled)
    if (choices) {
      clearQr()
      conceal()
      updateOptions()
    } else renderResult()
  }
  async function read() {
    if (panel.hidden || saving) return
    const request = ++reading
    const next = await bridge.getServerInfo()
    if (request !== reading || panel.hidden || saving) return
    if (!info) editing = next.phase === 'ready' && !next.network.enabled
    render(next)
  }
  function select(page, previous) {
    if (page === 'setup' && previous === currentSection) return
    generation++
    reading++
    conceal()
    clearQr()
    info = undefined
    if (page !== 'setup') return
    invitation = currentSection === 'invite-setup'
    fromHosts = currentSection === 'hosts-setup' || invitation
    title = el(fromHosts ? 'page-title' : 'setup-title')
    el('setup-local').checked = true
    el('setup-back').hidden = fromHosts
    el('setup-back').textContent = '取消'
    el('setup-choices').hidden = el('setup-result').hidden = true
    el('setup-error').textContent = ''
    network.replaceChildren()
    delete network.dataset.options
    title.textContent = '设置第一台电脑'
    intro.textContent = '正在读取这台电脑的设置…'
    title.focus({ preventScroll: true })
    void run(read)
  }
  save.onclick = async () => {
    if (saving || !info || save.disabled || switchingService || networkPanel.inert) return
    if (hasNetworkChanges()) {
      el('setup-error').textContent = '「自建登录地址」有未保存的更改。请先保存或还原。'
      el('setup-advanced').focus()
      return
    }
    const config = info.network
    const enabled = shared.checked
    if (enabled && !info.setupAddresses.includes(network.value)) return
    const here = generation
    saving = true
    reading++
    el('setup-error').textContent = ''
    setComputerBusy(true)
    el('setup-back').disabled = el('setup-advanced').disabled = panel.querySelector('fieldset').disabled = true
    updateOptions()
    try {
      await bridge.configureServer({ port: config.port, enabled, address: enabled ? network.value : config.address })
      if (generation !== here) return
      editing = false
      initialized = false
      listedAddresses = undefined
      await refresh()
      if (generation === here) {
        document.querySelector('main').scrollTop = 0
        title.focus({ preventScroll: true })
      }
    } catch (error) {
      if (generation === here) el('setup-error').textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    } finally {
      saving = false
      setComputerBusy(false)
      el('setup-back').disabled = el('setup-advanced').disabled = panel.querySelector('fieldset').disabled = false
      void run(read)
    }
  }
  el('setup-enable').onclick = () => { editing = true; render(info); title.focus() }
  el('setup-advanced').onclick = () => navigatePage('network')
  el('setup-back').onclick = () => {
    if (fromHosts) return backButton.click()
    if (editing && info?.phase === 'ready') { editing = false; render(info); title.focus(); return }
    void run(bridge.returnHome)
  }
  action('setup-open', () => fromHosts ? backButton.click() : bridge.openConsole())
  action('setup-retry', async () => { await bridge.retryHost(); await read() })
  return { select, read }
})()
