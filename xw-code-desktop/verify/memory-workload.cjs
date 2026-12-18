// Launched only by memory-macos.py. Keep real profiles and accounts out of the fixture.
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const mode = process.env.XW_MEM_CASE
const profile = process.env.DSH_DESKTOP_USER_DATA
if (!mode || !profile || !path.basename(profile).startsWith('xw-memory-')) throw Error('Use memory-macos.py')
const visible = process.argv.includes('--xw-memory-visible')
const sharedTexture = process.argv.includes('--xw-memory-shared-texture')
let frame
if (!visible) {
  app.setActivationPolicy('prohibited')
  if (!process.argv.includes('--xw-memory-offscreen')) throw Error('Missing offscreen flag')
  // Fail closed even if a later change accidentally tries to present the app.
  require('electron').dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1) }
  app.on('browser-window-created', (_event, win) => {
    win.show = win.showInactive = win.focus = () => app.exit(1)
    if (sharedTexture) {
      win.webContents.on('paint', ({ texture }) => {
        if (!texture) return app.exit(1)
        try {
          const { widgetType, visibleRect } = texture.textureInfo
          if (!frame && widgetType === 'frame') frame = { width: visibleRect.width, height: visibleRect.height }
        } finally {
          texture.release()
        }
      })
    } else {
      win.webContents.once('paint', (_event, _rect, image) => { frame = image.getSize() })
    }
  })
} else {
  app.setActivationPolicy('accessory')
  app.on('browser-window-created', (_event, win) => { win.show = () => win.showInactive() })
}
require('../main.js')

async function workload(turns, scenario) {
  const select = async selector => {
    for (let i = 0; i < 200; i++) {
      const element = document.querySelector(selector)
      if (element) return element
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw Error('Missing control ' + selector)
  }
  for (const [id, text] of [['login-email', 'reader@example.test'], ['login-password', 'test-only']]) {
    const element = await select('#' + id)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, text)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const client = window.__dshClient
  if (scenario === 'catalog') {
    const now = Date.now()
    client.listBackendCatalog = async backend => {
      // Keep the directory idle. The default mock has an animated running
      // session that triggers a copy of every frame in offscreen mode.
      if (backend !== 'codex') return { workspaces: [], sessions: [] }
      const workspaces = [], sessions = []
      for (let i = 0; i < 1000; i++) {
        const workspaceId = 'codex:project-' + i
        const path = '/demo/project-' + i
        const sessionIds = []
        workspaces.push({ workspaceId, backend, title: '项目 ' + i, path, sessionIds })
        for (let j = 0; j < 8; j++) {
          const sessionId = 'codex:example-' + i + '-' + j
          sessionIds.push(sessionId)
          sessions.push({ sessionId, workspaceId, backend, title: '项目 ' + i + ' 的会话 ' + j,
            cwd: path, updatedAt: now - i * 60000 - j * 1000 })
        }
      }
      return { workspaces, sessions }
    }
    for (const selector of ['[data-testid="login-submit"]', '[data-host-id="host-studio"]']) {
      const button = await select(selector)
      button.click()
    }
    await select('[data-session-id="codex:example-0-0"]')
    return
  }
  const read = client.history.bind(client)
  client.history = async (id, ...args) => {
    if (id !== 'codex:review-1') return read(id, ...args)
    const list = []
    const start = Date.now() - turns * 60000
    for (let i = 0; i < turns; i++) {
      const now = start + i * 60000
      list.push({ id: 'u' + i, role: 'user', text: '帮我检查一下第 ' + i + ' 个项目的文件和运行状态。', turn: i, createdAt: now })
      for (let k = 0; k < 3; k++) {
        list.push({ id: 't' + i + '-' + k, role: 'tool', toolState: 'completed', toolKind: 'read',
          text: 'Read file ' + k, toolInput: 'input ' + k, toolOutput: 'file ' + i + '\n' + 'const n = 8;\n'.repeat(80),
          turn: i, createdAt: now + 2000 })
      }
      list.push({ id: 'a' + i, role: 'assistant', turn: i, createdAt: now + 5000, turnCompletedAt: now + 6000,
        text: '检查结果 **' + i + '**\n\n- 已完成当前步骤。\n- 见 `source.ts`。\n\n' + ('以下是这次操作的输出和一些额外信息。'.repeat(6) + '\n\n').repeat(3) })
    }
    return list
  }
  for (const selector of ['#login-submit, [data-testid="login-submit"]', '[data-host-id="host-studio"]', '[data-session-id="codex:review-1"]']) {
    const button = await select(selector)
    button.click()
  }
  await select('[data-message-id="a' + (turns - 1) + '"]')
  if (scenario !== 'images') return
  const canvas = document.createElement('canvas')
  canvas.width = 3840
  canvas.height = 2160
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const transfer = new DataTransfer()
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = 'rgb(255,255,' + i * 32 + ')'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'
    for (let k = 0; k < 100; k++) ctx.fillText('Test screenshot page ' + i + ' line ' + k, 300, 20 * k)
    const blob = await new Promise(resolve => canvas.toBlob(resolve))
    transfer.items.add(new File([blob], i + '.png', { type: 'image/png' }))
  }
  canvas.width = 0
  const input = await select('#composer-input')
  input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
  for (let i = 0; i < 200; i++) {
    const images = [...document.querySelectorAll('img[data-testid="composer-image-preview"]')]
    if (images.length === 4 && images.every(img => img.naturalWidth)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw Error('Missing previews')
}

app.whenReady().then(async () => {
  const win = BrowserWindow.getAllWindows()[0]
  const page = win.webContents
  while (!(visible ? win.isVisible() : frame) || page.isLoading()) await wait(100)
  if (!visible && (win.isVisible() || win.isFocused() || !page.isOffscreen())) throw Error('Expected offscreen rendering')
  if (mode === 'local') {
    const status = path.join(profile, 'desktop-status.json')
    const marker = path.join(profile, 'connected')
    const checkConnection = async () => {
      const state = JSON.parse(fs.readFileSync(status))
      if (state.hostStatus === 'error' || state.phase === 'error') throw Error('Local services failed')
      const connected = state.hostStatus === 'ready' && state.hostOnline &&
        page.getURL() === state.url + '/' && !page.isLoadingMainFrame() &&
        await page.executeJavaScript('window.__dshClient?.getState() === "connected"').catch(() => false)
      if (connected) fs.writeFileSync(marker, 'yes')
      else if (fs.existsSync(marker)) fs.unlinkSync(marker)
      return connected
    }
    while (!fs.existsSync(status) || !await checkConnection()) await wait(100)
    const timer = setInterval(() => checkConnection().catch(() => {
      if (fs.existsSync(marker)) fs.unlinkSync(marker)
    }), 1000)
    app.once('before-quit', () => clearInterval(timer))
  } else if (['chat', 'images', 'catalog'].includes(mode)) {
    // Allow requestAnimationFrame to run consistently even if another window covers this one.
    page.setBackgroundThrottling(false)
    await win.loadURL(page.getURL().split('?')[0] + '?mock=1')
    const turns = mode === 'chat' ? Number(process.env.XW_MEM_TURNS) : 5
    await page.executeJavaScript('(' + workload.toString() + ')(' + turns + ',' + JSON.stringify(mode) + ')')
  } else {
    while (!await page.executeJavaScript('!!document.querySelector("#login-password")')) await wait(100)
    if (mode === 'tray') {
      await wait(3000)
      win.once('closed', () => fs.writeFileSync(path.join(profile, 'released'), 'yes'))
      win.close()
    }
  }
  const viewport = await page.executeJavaScript('({width:innerWidth,height:innerHeight,scale:devicePixelRatio})')
  if (!visible && (viewport.scale !== 2 || frame.width !== viewport.width * 2 || frame.height !== viewport.height * 2)) {
    throw Error('Unexpected offscreen backing size')
  }
  const rows = mode === 'catalog' ? await page.executeJavaScript(
    `document.querySelectorAll('[data-session-id^="codex:example-"]').length`) : undefined
  fs.writeFileSync(path.join(profile, 'memory-ready'), JSON.stringify({ viewport, visible, rows, sharedTexture, frame }))
}).catch(error => {
  console.error(error)
  app.quit()
})
