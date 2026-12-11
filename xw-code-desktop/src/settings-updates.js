{
  const status = el('update-status')
  const check = el('check-updates')
  const install = el('install-update')
  const progress = el('update-progress')
  let state = {}
  let revision = 0

  function render(next) {
    state = next
    const { phase, latestVersion, downloadedBytes = 0, totalBytes } = state
    const version = latestVersion ? 'v' + latestVersion.replace(/^v/, '') : '新版本'
    const summaries = {
      idle: '可在这里检查桌面版更新。',
      checking: '正在检查更新…',
      current: state.recentOnly ? '近期发布中没有发现更新版本。' :
        latestVersion ? '当前已是最新版本。' : '暂时没有适用于此版本的发布。',
      downloading: '正在下载 ' + version + '，可以继续使用。',
      ready: version + ' 已下载，重启即可更新。',
      installing: '正在重启并应用更新…',
      manual: state.message || (version + ' 可从发布页下载安装。'),
      error: state.message || '更新失败，请重试。',
    }
    // Keep the live region quiet while individual download chunks arrive.
    if (status.textContent !== summaries[phase]) status.textContent = summaries[phase]
    check.hidden = ['downloading', 'ready', 'installing'].includes(phase)
    check.disabled = phase === 'checking'
    check.textContent = phase === 'error' ? '重试' : '检查更新'
    install.hidden = phase !== 'ready' && phase !== 'installing'
    install.disabled = phase === 'installing'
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

  async function request(invoke, phase) {
    const requested = ++revision
    if (phase) render({ ...state, phase })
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

  check.onclick = () => request(bridge.checkForUpdates, 'checking')
  install.onclick = () => request(bridge.installUpdate, 'installing')
  const unsubscribe = bridge.onUpdateState(snapshot => {
    revision++
    render(snapshot)
  })
  window.addEventListener('pagehide', unsubscribe, { once: true })
  void request(bridge.getUpdateState)
}
