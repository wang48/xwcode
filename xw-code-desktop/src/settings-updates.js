{
  const status = el('update-status')
  const check = el('check-updates')
  const download = el('download-update')
  const automatic = el('auto-download')
  const install = el('install-update')
  const rail = el('rail-update')
  const progress = el('update-progress')
  let state = {}
  let revision = 0

  function render(next) {
    state = next
    const { phase, latestVersion, downloadedBytes = 0, totalBytes } = state
    const version = latestVersion ? 'v' + latestVersion.replace(/^v/, '') : '新版本'
    const summaries = {
      idle: state.hint || '自动检查更新，安装前会请你确认。',
      checking: '正在检查更新…',
      available: '发现新版本 ' + version + '，确认后开始下载。',
      current: state.recentOnly ? '近期发布中没有发现更新版本。' :
        latestVersion ? '当前已是最新版本。' : '暂时没有适用于此版本的发布。',
      downloading: '正在下载 ' + version + '，可以继续使用。',
      ready: version + ' 已下载。确认后将重启并安装，也可稍后更新。',
      installing: '正在重启并应用更新…',
      manual: version + ' ' + (state.message || '可从发布页下载安装。'),
      error: state.message || '更新失败，请重试。',
    }
    // Keep the live region quiet while individual download chunks arrive.
    if (status.textContent !== summaries[phase]) status.textContent = summaries[phase]
    const retry = phase === 'error' && state.retryDownload
    check.hidden = Boolean(retry) || ['available', 'downloading', 'ready', 'installing'].includes(phase)
    check.disabled = phase === 'checking'
    check.textContent = phase === 'error' ? '重试' : '检查更新'
    download.hidden = phase !== 'available' && !retry
    download.textContent = retry ? '重试下载' : '下载更新'
    el('auto-download-row').hidden = !!state.hint || phase === 'manual' || typeof state.autoDownload !== 'boolean'
    automatic.checked = state.autoDownload === true
    automatic.disabled = phase === 'installing'
    install.hidden = phase !== 'ready' && phase !== 'installing'
    install.disabled = phase === 'installing'
    // The fallback settings window has its own rail when there is no Web workspace.
    rail.hidden = !latestVersion || (phase !== 'available' && phase !== 'ready')
    if (!rail.hidden) {
      rail.dataset.phase = phase
      rail.title = rail.ariaLabel = (phase === 'ready' ? '重启并更新' : '下载更新') + ' · XW Code ' + version
    }
    el('open-update').hidden = phase !== 'manual' && phase !== 'error' && !(phase === 'current' && state.recentOnly)
    el('update-transfer').hidden = phase !== 'downloading'
    if (phase === 'downloading') {
      if (totalBytes > 0) {
        progress.max = totalBytes
        progress.value = Math.min(downloadedBytes, totalBytes)
        el('update-size').textContent = Math.floor(progress.value / totalBytes * 100) + '%'
      } else {
        progress.removeAttribute('value')
        el('update-size').textContent = '已下载 ' + (downloadedBytes / 1048576).toFixed(1) + ' MiB'
      }
    }
  }

  async function request(invoke) {
    const requested = ++revision
    try {
      const snapshot = await invoke()
      if (requested === revision && snapshot?.phase) render(snapshot)
    } catch (error) {
      if (requested === revision) {
        const message = error.message?.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
        render({ ...state, phase: 'error', message })
      }
    }
  }

  // The native prompt can be cancelled. Only the updater can start a transfer or install.
  async function confirmVersion(button, invoke) {
    if (button.hidden || button.disabled || !state.latestVersion) return
    const version = state.latestVersion
    button.disabled = true
    try {
      await request(() => invoke(version))
    } finally {
      button.disabled = button === install && state.phase === 'installing'
    }
  }
  check.onclick = () => {
    render({ ...state, phase: 'checking' })
    return request(bridge.checkForUpdates)
  }
  download.onclick = () => confirmVersion(download, bridge.downloadUpdate)
  automatic.onchange = () => request(() => bridge.setAutoDownload(automatic.checked))
  install.onclick = () => confirmVersion(install, bridge.installUpdate)
  rail.onclick = () => {
    if (rail.hidden) return
    if (state.phase === 'ready') return install.onclick()
    if (state.phase === 'available') return download.onclick()
  }
  const unsubscribe = bridge.onUpdateState(snapshot => {
    revision++
    render(snapshot)
  })
  window.addEventListener('pagehide', unsubscribe, { once: true })
  void request(bridge.getUpdateState)
}
