const minute = 60_000
const interval = 15 * minute
const retries = [30_000, 2 * minute, 5 * minute]

// One timer per packaged app. A manual check owns the next deadline too,
// even if an earlier background lookup is still finishing.
function scheduleUpdateChecks({ updater, net, app, powerMonitor, ipcMain, canReportOnline, onError }) {
  let timer
  let due
  let lastCheck = Date.now()
  let lastReconnect = -Infinity
  let failures = 0
  let attempt = 0
  let stopped = false

  function schedule(delay) {
    clearTimeout(timer)
    due = Date.now() + delay
    timer = setTimeout(() => check(true).catch(onError), delay)
    timer.unref?.()
  }

  async function check(background = false) {
    if (stopped) return updater.snapshot()
    const id = ++attempt
    clearTimeout(timer)
    due = 0
    let failed = true
    try {
      if (background) {
        const state = updater.snapshot()
        if (['checking', 'downloading', 'ready', 'installing'].includes(state.phase)) {
          failed = false
          return state
        }
        if (!net.isOnline()) return state
      }
      const result = await updater.check({ background })
      failed = result.refreshFailed || (result.phase === 'error' && !result.latestVersion)
      return result
    } finally {
      if (!stopped && id === attempt) {
        lastCheck = Date.now()
        const retry = failed ? retries[failures] : undefined
        failures = failed ? failures + 1 : 0
        schedule(retry ?? interval)
      }
    }
  }

  // The OS may pause the timer clock during sleep, leaving a wall-clock
  // deadline in the past on resume. A zero deadline means a lookup is active.
  function bringForward(minAge) {
    const now = Date.now()
    if (!due || now - lastCheck < minAge || (due >= now && due <= now + 1000)) return false
    schedule(1000)
    return true
  }
  function wake() {
    bringForward(5 * minute)
  }
  function online(event) {
    const now = Date.now()
    if (!canReportOnline(event) || now - lastReconnect < minute) return
    if (bringForward(failures ? 0 : minute)) lastReconnect = now
  }

  app.on('browser-window-focus', wake)
  powerMonitor.on('resume', wake)
  ipcMain.on('desktop:update-online', online)
  schedule(3000)
  return {
    check,
    stop() {
      stopped = true
      clearTimeout(timer)
      app.off('browser-window-focus', wake)
      powerMonitor.off('resume', wake)
      ipcMain.off('desktop:update-online', online)
    },
  }
}

module.exports = { scheduleUpdateChecks }
