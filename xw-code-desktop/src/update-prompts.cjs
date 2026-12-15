// A click starts the verified offer. Only restarting requires a dialog.
function createUpdatePrompts({ updater, getWindow, isQuitting, showMessageBox, editState, showDetails, onInstalled }) {
  let remindedVersion
  let prompting = false

  async function request(action, version) {
    if (action !== 'available' && action !== 'ready') return updater.snapshot()
    const win = getWindow()
    const matches = () => {
      const { phase, latestVersion, retryDownload } = updater.snapshot()
      return version && version === latestVersion && (phase === action ||
        (action === 'available' && phase === 'error' && retryDownload))
    }
    if (prompting || !win || win.isDestroyed() || isQuitting() || !matches()) return updater.snapshot()
    // The updater publishes ready before the download promise settles.
    // Don't hold the dialog guard while awaiting the transfer.
    if (action === 'available') return updater.download(version)
    prompting = true
    try {
      const { drafts, shared } = editState()
      const { response } = await showMessageBox(win, {
        type: 'question', defaultId: 0, cancelId: 0,
        message: '重启并更新到 XW Code ' + version + '？',
        detail: [
          drafts && '工作区有尚未发送的草稿。',
          shared && '重启会关闭共享 DSH 窗口，请先保存其中未发送的内容。',
          '安装包已下载。选择稍后，下次启动时会再次提醒。',
        ].filter(Boolean).join('\n'),
        buttons: [drafts || shared ? '继续编辑' : '稍后', '重启并更新'],
      })
      remindedVersion = version
      if (response !== 1 || isQuitting() || win.isDestroyed() || getWindow() !== win || !matches()) {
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
    const { phase, latestVersion } = updater.snapshot()
    if (phase !== 'ready' || latestVersion === remindedVersion) return
    const win = getWindow()
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) await request(phase, latestVersion)
  }

  return { request, remind }
}

module.exports = { createUpdatePrompts }
