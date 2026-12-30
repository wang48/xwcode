let dshPending = false

function renderDsh({ dsh, phase, hostEnabled = phase === 'ready' }) {
  const button = el('toggle-dsh')
  const busy = dshPending || dsh?.changing
  const paused = Boolean(dsh?.paused)
  button.hidden = !(busy || dsh?.active || paused)
  button.disabled = busy || !dsh?.enabled
  button.textContent = paused ? '恢复 DSH' : '暂停 DSH'
  const status = el('dsh-status')
  status.textContent = busy ? '正在切换本机会话服务…'
    : paused && !hostEnabled ? '已暂停。请先在「我的电脑」恢复共享。'
    : paused ? '已暂停，重启 XW Code 后重新检测。'
    : !hostEnabled ? '本机会话服务未启动'
    : dsh?.copyFailed ? '未能准备 DSH 运行文件。请确认更新已完成且磁盘空间充足，再到「应用与维护」点「重试启动」。'
    : dsh?.active && dsh.isolated ? '已连接，可更新原应用。更新后暂停再恢复 DSH 即可使用新版。'
    : dsh?.active ? '已连接，更新前请先暂停。'
    : '未连接'
  button.onclick = () => run(async () => {
    if (button.disabled || dshPending) return
    dshPending = true
    button.disabled = true
    status.textContent = '正在切换本机会话服务…'
    try {
      await bridge.setDshPaused(!paused)
    } finally {
      dshPending = false
      await refresh()
    }
  })
}
