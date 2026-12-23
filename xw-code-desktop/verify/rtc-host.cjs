// Isolated Electron Host carrier for the Web integration suite. Never starts
// the desktop workspace, an installed agent or the user's regular profile.
const { app, WebContentsView, MessageChannelMain } = require('electron')
const { spawn } = require('node:child_process')
const path = require('node:path')
const { attachHostRtc } = require('../src/host-rtc.cjs')
const profile = path.join(process.cwd(), 'test-electron')
require('node:fs').mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', app.getPath('userData'))
app.dock?.hide()
app.on('window-all-closed', () => {})
app.whenReady().then(() => {
  const child = spawn(process.execPath, [process.argv[2]], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, HOME: process.cwd(), USERPROFILE: process.cwd(), XW_DESKTOP_RTC: '1', ELECTRON_RUN_AS_NODE: '1' } })
  attachHostRtc(child, { WebContentsView, MessageChannelMain })
  child.on('message', data => {
    if (data?.type === 'xw-rtc') {
      if (data.data?.method === 'create') console.log('Desktop RTC responder created')
      return
    }
    if (data?.command && process.connected) process.send(data)
  })
  process.on('message', command => child.send(command))
  process.once('disconnect', () => child.kill())
  process.once('SIGTERM', () => child.kill())
  child.once('exit', code => app.exit(code ?? 0))
})
