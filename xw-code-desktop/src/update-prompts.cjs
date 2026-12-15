// One reminder per process. Keep confirmation in the main process, including
// the version check after the dialog: an offer can change while it is open.
function createUpdatePrompts({ updater, getWindow, isQuitting, showMessageBox, editState, showDetails, onInstalled }) {
  let startupPending = true
  let prompting = false

  async function request(action, version) {
    if (!['available', 'ready', 'manual'].includes(action)) return updater.snapshot()
    const win = getWindow()
    const matches = () => {
      const { phase, latestVersion, retryDownload } = updater.snapshot()
      return version && version === latestVersion && (phase === action ||
        (action === 'available' && phase === 'error' && retryDownload))
    }
    if (prompting || !win || win.isDestroyed() || isQuitting() || !matches()) return updater.snapshot()
    startupPending = false
    prompting = true
    try {
      const { drafts, shared } = editState()
      const options = action === 'ready' ? {
        message: '重启并更新到 XW Code ' + version + '？',
        detail: [
          drafts && '工作区有尚未发送的草稿。',
          shared && '重启会关闭共享 DSH 窗口，请先保存其中未发送的内容。',
          '安装包已下载。选择稍后，下次启动时会再次提醒。',
        ].filter(Boolean).join('\n'),
        buttons: [drafts || shared ? '继续编辑' : '稍后', '重启并更新'],
      } : action === 'manual' ? {
        message: '发现 XW Code ' + version,
        detail: '此安装需要手动更新，可在「关于」中查看详情。',
        buttons: ['稍后', '查看详情'],
      } : {
        message: '下载 XW Code ' + version + '？',
        detail: '下载期间可以继续工作。重启安装前会再次询问。',
        buttons: ['稍后', '下载更新'],
      }
      const { response } = await showMessageBox(win, { type: 'question', ...options, defaultId: 0, cancelId: 0 })
      if (response !== 1 || isQuitting() || win.isDestroyed() || getWindow() !== win || !matches()) {
        return updater.snapshot()
      }
      if (action === 'available') return updater.download(version)
      if (action === 'manual') {
        showDetails()
        return updater.snapshot()
      }
      const result = await updater.install()
      if (result.phase === 'installing') await onInstalled()
      else if (!isQuitting()) showDetails()
      return result
    } finally {
      prompting = false
    }
  }

  async function remind() {
    if (!startupPending) return
    const { phase, latestVersion } = updater.snapshot()
    // An offline launch may still get its first result after reconnection.
    // Later polling, tray restores and focus changes should only update the icon.
    if (phase === 'current' || (phase === 'error' && latestVersion)) startupPending = false
    if (!['available', 'ready', 'manual'].includes(phase)) return
    const win = getWindow()
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) await request(phase, latestVersion)
  }

  return { request, remind, dismissStartup() { startupPending = false } }
}

module.exports = { createUpdatePrompts }
