// This preference lasts until the app quits. Restarting just the local
// services (or retrying the Host) must not reacquire Harness during an update.
function createDshMaintenance({ current, confirm, probe, restart }) {
  let paused = false
  let desktop = false
  let changing = false

  function snapshot() {
    const { active, ready } = current()
    return { active, paused, changing, enabled: ready && !changing && (active || paused) }
  }

  function runtimeForStart(options) {
    if (options) return options.dsh
    return paused ? null : probe()
  }

  async function setPaused(next, authorize) {
    if (typeof next !== 'boolean' || next === paused || !snapshot().enabled) {
      throw new Error('本机会话服务状态已变化，请刷新后重试。')
    }
    const { server, host } = current()
    const action = next ? '暂停 DSH' : '恢复 DSH'
    changing = true
    try {
      const { response } = await confirm({
        type: 'warning', defaultId: 0, cancelId: 0, buttons: ['取消', action],
        message: action + '并重启本机会话服务？',
        detail: [
          'Codex、Claude 等会短暂断开，运行中的任务可能中断。请等任务结束后再继续。',
          next ? '共享 DSH 窗口将关闭，请先保存草稿。暂停后可更新 DeepSeek Harness，重启 XW Code 后会自动恢复检测。'
            : '将重新检测本机的 DeepSeek Harness，请确认已完成更新。',
        ].join('\n'),
      })
      if (response !== 1) return
      const dsh = next ? null : await probe()
      authorize()
      const now = current()
      if (!now.ready || now.server !== server || now.host !== host) {
        throw new Error('本机会话服务已变化，请刷新后重试。')
      }
      if (next) {
        desktop = host.spawnfile !== process.execPath
        paused = true
      } else if (!dsh || desktop !== (dsh.executable !== process.execPath)) {
        // Never switch a desktop user to a separately installed CLI while
        // the official installer has temporarily removed its application.
        throw new Error('未检测到兼容的原 DSH 安装。请完成更新后再恢复。')
      }
      const result = await restart({ dsh })
      if (server !== current().server || result.mode !== 'real' || result.error) {
        throw new Error('本机会话服务未能重新连接，请在「应用与维护」中检查日志并重试。')
      }
      if (next && (result.health?.harness || current().active)) {
        paused = false
        throw new Error('DSH 仍在运行，请稍后重试暂停。')
      }
      if (!next && !result.health?.harness) {
        throw new Error('DSH 启动失败，仍处于暂停状态。请检查安装后重试。')
      }
      paused = next
    } finally {
      changing = false
    }
  }

  return { snapshot, setPaused, runtimeForStart }
}

module.exports = { createDshMaintenance }
