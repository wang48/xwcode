let dshPending = false

function renderDsh({ dsh, phase }) {
  const button = el('toggle-dsh')
  const busy = dshPending || dsh?.changing
  const paused = Boolean(dsh?.paused)
  button.hidden = !(busy || dsh?.active || paused)
  button.disabled = busy || !dsh?.enabled
  button.textContent = paused ? '恢复 DSH' : '暂停 DSH'
  const status = el('dsh-status')
  status.textContent = busy ? '正在切换本机会话服务…'
    : paused && phase !== 'ready' ? 'DSH 已暂停。请先开启本机服务，再恢复 DSH。'
    : paused ? 'DSH 已暂停。更新后可手动恢复，重启 XW Code 也会重新检测。'
    : phase !== 'ready' ? '本机服务未启动。'
    : dsh?.active ? 'DSH 已接入。更新 DeepSeek Harness 前请先暂停。'
    : '本机会话服务未接入 DSH。'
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
