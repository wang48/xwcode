// Electron preload — minimal, context-isolated bridge for the desktop shell.
//
// The web console itself is unchanged (xw-code-web/app); this bridge only adds
// desktop affordances (status, address copy, service restart, quit, folders).
const { contextBridge, ipcRenderer, webFrame } = require('electron')
const settingsDocument = location.protocol === 'file:' && location.pathname.endsWith('/server-manager.html')
const directDocument = process.isMainFrame && location.protocol === 'file:' &&
  location.pathname.endsWith('/index.html') && location.search === '?local'
const supportsWorkspaceSettings = process.argv.includes('--dsh-workspace-settings')
if (process.isMainFrame && (settingsDocument || supportsWorkspaceSettings)) {
  window.addEventListener('online', () => ipcRenderer.send('desktop:update-online'))
}
const sharedTheme = process.isMainFrame && process.argv.includes('--dsh-shared-theme')
  ? ipcRenderer.sendSync('desktop:settings-theme') : null
if (process.isMainFrame && !settingsDocument) {
  contextBridge.exposeInMainWorld('desktopAppearance', { theme: sharedTheme })
}
if (process.isMainFrame && settingsDocument && supportsWorkspaceSettings) {
  const sectionArgument = process.argv.find(argument => argument.startsWith('--dsh-settings-section='))
  const initialSection = sectionArgument?.slice('--dsh-settings-section='.length)
  const widthArgument = process.argv.find(argument => argument.startsWith('--dsh-settings-sidebar='))
  // The workspace can expand behind this view while its document is loading.
  const layout = initialSection && process.argv.includes('--dsh-settings-layout')
    ? ipcRenderer.sendSync('desktop:initial-settings-layout') : null
  let sidebarWidth = layout?.sidebarWidth ?? (Number(widthArgument?.split('=')[1]) || 0)
  let sidebarHasTitle = layout?.sidebarHasTitle === true
  function alignSidebar() {
    const root = document.documentElement
    if (!initialSection || !root) return
    root.toggleAttribute('data-workspace-columns', sidebarWidth > 0)
    root.toggleAttribute('data-workspace-settings-heading', sidebarWidth > 0 && sidebarHasTitle)
    if (sidebarWidth > 0) root.style.setProperty('--workspace-sidebar-width', sidebarWidth + 'px')
    else root.style.removeProperty('--workspace-sidebar-width')
  }
  contextBridge.exposeInMainWorld('desktopSettingsView', {
    embedded: Boolean(initialSection),
    theme: sharedTheme,
    alignSidebar,
    currentSection: () => initialSection,
    readSection: () => ipcRenderer.invoke('desktop:current-settings'),
    selectSection: section => ipcRenderer.send('desktop:settings-section-changed', section),
  })
  ipcRenderer.on('desktop:settings-sidebar', (_event, width, hasTitle) => {
    if (!Number.isFinite(width) || width < 0) return
    sidebarWidth = width
    sidebarHasTitle = hasTitle === true
    alignSidebar()
  })
  ipcRenderer.on('desktop:workspace-theme', (_event, theme) => {
    if ((theme === 'light' || theme === 'dark') && document.documentElement) document.documentElement.dataset.theme = theme
  })
}
let reportWorkspaceLayout
if (process.isMainFrame) {
  window.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement
    root.dataset.desktopPlatform = process.platform
    if (process.argv.includes('--xw-preview')) root.dataset.xwPreview = 'true'
    if (root.hasAttribute('data-embedded')) return
    // Keep background sessions and unread updates live, but don't keep a
    // compositor running for their activity rings while another app has focus.
    const syncActivity = () => root.toggleAttribute('data-desktop-inactive', document.hidden || !document.hasFocus())
    window.addEventListener('focus', syncActivity)
    window.addEventListener('blur', syncActivity)
    document.addEventListener('visibilitychange', syncActivity)
    syncActivity()
    const appRoot = document.getElementById('root')
    let toolbar
    let menuBar
    let rail
    let lastTheme, lastHeight, lastLeft, lastTop, lastScale, lastSidebarWidth, lastSidebarHasTitle
    const syncFrame = () => {
      const rect = toolbar?.getBoundingClientRect()
      const captionRow = menuBar?.getBoundingClientRect() ?? rect
      const height = captionRow ? Math.round(captionRow.height * webFrame.getZoomFactor()) : 32
      const theme = root.dataset.theme
      if ((theme === 'light' || theme === 'dark') && (theme !== lastTheme || height !== lastHeight)) {
        ipcRenderer.send('desktop:window-theme', theme, height)
        lastTheme = theme
        lastHeight = height
      }
      if (!appRoot) return
      const left = rail && rect ? Math.round(rail.getBoundingClientRect().right) : null
      const top = left !== null ? Math.round(rect.bottom) : null
      const contentLeft = toolbar?.closest('.shell-main')?.getBoundingClientRect().left
      const sidebarWidth = left !== null && contentLeft !== undefined ? Math.max(0, contentLeft - left) : 0
      const sidebarHasTitle = !!appRoot.querySelector('.sidebar-settings-heading')
      const scale = window.devicePixelRatio
      if (left !== lastLeft || top !== lastTop || scale !== lastScale ||
          sidebarWidth !== lastSidebarWidth || sidebarHasTitle !== lastSidebarHasTitle) {
        ipcRenderer.send('desktop:workspace-layout', left === null ? null : { left, top, sidebarWidth, sidebarHasTitle })
        lastLeft = left
        lastTop = top
        lastScale = scale
        lastSidebarWidth = sidebarWidth
        lastSidebarHasTitle = sidebarHasTitle
      }
    }
    const size = new ResizeObserver(syncFrame)
    const shellChange = new MutationObserver(syncFrame)
    let observedShell
    const findToolbar = () => {
      const shell = appRoot?.querySelector('.shell')
      const nextToolbar = shell?.querySelector('.topbar')
      const nextMenuBar = shell?.querySelector('.desktop-menu-bar')
      const nextRail = shell?.querySelector('.desktop-rail')
      if (shell !== observedShell) {
        // Showing the settings heading can leave an already-open sidebar at the same width.
        shellChange.disconnect()
        if (shell) shellChange.observe(shell, { attributes: true, attributeFilter: ['data-settings-visible'] })
        observedShell = shell
      }
      if (nextToolbar !== toolbar || nextRail !== rail || nextMenuBar !== menuBar) {
        size.disconnect()
        toolbar = nextToolbar
        menuBar = nextMenuBar
        rail = nextRail
        if (toolbar) size.observe(toolbar)
        if (menuBar) size.observe(menuBar)
        if (rail) size.observe(rail)
      }
      syncFrame()
    }
    reportWorkspaceLayout = findToolbar
    if (appRoot) new MutationObserver(findToolbar).observe(appRoot, { childList: true })
    new MutationObserver(syncFrame).observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    window.addEventListener('resize', syncFrame)
    findToolbar()
  })
}

function openSettings(section) {
  reportWorkspaceLayout?.()
  return ipcRenderer.invoke('desktop:open-server-manager', section)
}

let lastUnreadCount = 0
let lastBadgeSize = 0
function paintUnreadBadge(count, size) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = '#25252b'
  ctx.beginPath()
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#fff'
  const label = count > 99 ? '99+' : String(count)
  const em = label.length === 1 ? 13 : label.length === 2 ? 11 : 8
  ctx.font = `500 ${Math.round(em * size / 16)}px "Segoe UI", sans-serif`
  const ink = ctx.measureText(label)
  const x = Math.round((size + ink.actualBoundingBoxLeft - ink.actualBoundingBoxRight) / 2)
  const y = Math.round((size + ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2)
  ctx.fillText(label, x, y)
  return Buffer.from(canvas.toDataURL('image/png').split(',')[1], 'base64')
}

function reportUnreadCount(count) {
  if (!Number.isSafeInteger(count) || count < 0) return
  if (process.platform !== 'win32' || count === 0) {
    lastUnreadCount = count
    lastBadgeSize = 0
    ipcRenderer.send('desktop:unread-count', count)
    return
  }
  // Browser zoom also contributes to devicePixelRatio; the taskbar only follows monitor DPI.
  const size = Math.max(16, Math.min(128, Math.round(16 * window.devicePixelRatio / webFrame.getZoomFactor())))
  if (count === lastUnreadCount && size === lastBadgeSize) return
  const png = paintUnreadBadge(count, size)
  if (!png) return
  lastUnreadCount = count
  lastBadgeSize = size
  ipcRenderer.send('desktop:unread-count', count, png, size)
}

if (process.isMainFrame && !settingsDocument && process.platform === 'win32') {
  function watchDisplayScale() {
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', () => {
      watchDisplayScale()
      if (lastUnreadCount) reportUnreadCount(lastUnreadCount)
    }, { once: true })
  }
  watchDisplayScale()
}
if (process.isMainFrame && !settingsDocument && supportsWorkspaceSettings) {
  const updates = {
    onUpdate(callback) {
      const listener = (_event, indicator) => callback(indicator)
      ipcRenderer.on('desktop:update-indicator', listener)
      ipcRenderer.send('desktop:read-update-indicator')
      return () => ipcRenderer.removeListener('desktop:update-indicator', listener)
    },
    requestUpdate: (phase, version) => {
      if (!navigator.userActivation.isActive) return Promise.resolve()
      return ipcRenderer.invoke('desktop:request-update', phase, version)
    },
  }
  if (process.platform === 'win32') contextBridge.exposeInMainWorld('desktopChrome', {
    platform: 'win32',
    ...updates,
    openMenu: (name, x, y) => {
      reportWorkspaceLayout?.()
      return ipcRenderer.invoke('desktop:open-menu', name, x, y)
    },
  })
  if (process.platform === 'darwin' && process.argv.includes('--xw-mac-titlebar')) {
    contextBridge.exposeInMainWorld('desktopChrome', { platform: 'darwin', ...updates })
  }
}
// No exposed token getter: only a main-process port created after native
// confirmation may request the current login's device access token.
if (process.isMainFrame && supportsWorkspaceSettings && location.pathname === '/__dsh_console__/index.html') {
  let grant
  ipcRenderer.on('desktop:host-grant', (event, target) => {
    const [reply] = event.ports
    if (!reply) return
    try {
      const session = JSON.parse(localStorage.getItem('dshRemote.credentials.v1') || 'null')
      if (target.endpoint === location.origin && session?.serverUrl === location.origin &&
          session.account === target.account && session.accessTokenExpiresAt > Date.now()) {
        const identity = { endpoint: location.origin, account: session.account, deviceId: session.deviceId }
        if (!target.generation) {
          const generation = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
          grant = { generation, token: session.accessToken, deviceId: session.deviceId, expires: Date.now() + 120000, used: false }
          setTimeout(() => { if (grant?.generation === generation) grant = undefined }, 120000)
          reply.postMessage({ ...identity, generation })
        } else if (grant?.generation === target.generation && grant.deviceId === session.deviceId &&
            grant.token === session.accessToken && grant.expires > Date.now() && grant.used === !!target.verifyOnly) {
          const response = { ...identity, generation: grant.generation }
          if (target.verifyOnly) grant = undefined
          else {
            grant.used = true
            response.accessToken = session.accessToken
          }
          reply.postMessage(response)
        } else { grant = undefined; reply.postMessage(null) }
      } else { grant = undefined; reply.postMessage(null) }
    } catch { reply.postMessage(null) } finally { reply.close() }
  })
}
if (process.isMainFrame && supportsWorkspaceSettings && !settingsDocument &&
    (directDocument || location.pathname === '/' || location.pathname === '/__dsh_console__/index.html')) {
  // The native dialog is the final consent boundary. No general shell bridge
  // or local service information is exposed to a connected server.
  contextBridge.exposeInMainWorld('desktopHandoff', {
    claudeStatus: hostId => ipcRenderer.invoke('desktop:claude-status', hostId),
    resumeClaude: (hostId, id, cwd, receipt) => ipcRenderer.invoke('desktop:resume-claude', hostId, id, cwd, receipt),
  })
}
if (process.isMainFrame) contextBridge.exposeInMainWorld('desktopSettings', {
  open: openSettings,
  confirmLogout: () => ipcRenderer.invoke('desktop:confirm-logout'),
  ...(!settingsDocument && supportsWorkspaceSettings && {
    async publishedHostIssue(account, deviceId) {
      if (location.pathname !== '/__dsh_console__/index.html') return
      const session = JSON.parse(localStorage.getItem('dshRemote.credentials.v1') || 'null')
      if (session?.serverUrl === location.origin && session.account === account) {
        return ipcRenderer.invoke('desktop:published-host-issue', account, deviceId)
      }
    },
    onReadHostDirectory: callback => {
      const listener = async event => {
        const [reply] = event.ports
        if (!reply) return
        try { reply.postMessage({ directory: await callback() }) }
        catch (error) { reply.postMessage({ error: error?.message || '读取主机列表失败。' }) }
        finally { reply.close() }
      }
      ipcRenderer.on('desktop:read-workspace-hosts', listener)
      return () => ipcRenderer.removeListener('desktop:read-workspace-hosts', listener)
    },
    onManagedHostRemoved: callback => {
      const listener = (_event, target) => callback(target)
      ipcRenderer.on('desktop:managed-host-removed', listener)
      return () => ipcRenderer.removeListener('desktop:managed-host-removed', listener)
    },
    takeWorkspaceComputer: account => ipcRenderer.invoke('desktop:take-workspace-computer', account),
    onOpenWorkspaceComputer: callback => {
      const listener = (_event, target) => callback(target)
      ipcRenderer.on('desktop:open-workspace-computer', listener)
      return () => ipcRenderer.removeListener('desktop:open-workspace-computer', listener)
    },
  }),
  reportPendingDrafts: pending => ipcRenderer.send('desktop:workspace-drafts', pending === true),
  ...(!settingsDocument && (process.platform === 'win32' || process.platform === 'darwin') && { reportUnreadCount }),
  close: () => ipcRenderer.invoke('desktop:close-settings'),
  localServerState: () => ipcRenderer.invoke('desktop:local-server-state'),
  localServiceInfo: () => ipcRenderer.invoke('desktop:local-service-info'),
  onVisibilityChange: callback => {
    // A renderer may reload a new preload before its running main process is updated.
    if (!supportsWorkspaceSettings) { callback(null); return () => {} }
    let waitingForSnapshot = true
    const listener = (_event, section) => {
      waitingForSnapshot = false
      callback(section)
    }
    ipcRenderer.on('desktop:settings-visibility', listener)
    ipcRenderer.invoke('desktop:current-settings').then(section => {
      if (waitingForSnapshot) callback(section)
    }).catch(() => { if (waitingForSnapshot) callback(null) })
    return () => {
      waitingForSnapshot = false
      ipcRenderer.removeListener('desktop:settings-visibility', listener)
    }
  },
})
const localConsole = process.isMainFrame && location.pathname === '/' && ipcRenderer.sendSync('desktop:is-console-origin')
if (localConsole) {
  contextBridge.exposeInMainWorld('desktopLocalLogin', () => ipcRenderer.invoke('desktop:local-login'))
}
if (!directDocument && process.isMainFrame && process.argv.includes('--xw-login-servers')) {
  const home = location.protocol === 'file:' && location.pathname.endsWith('/index.html')
  if (home || localConsole) {
    contextBridge.exposeInMainWorld('desktopLoginServers', {
      list: () => ipcRenderer.invoke('desktop:login-servers'),
      connect: address => ipcRenderer.invoke('desktop:connect-login-server', address),
    })
  } else if (location.pathname === '/__dsh_console__/index.html') {
    // Only a fresh, untouched sign-in page can be recreated from its URL.
    // Check the live fields as well as user activation (e.g. autofill).
    ipcRenderer.on('desktop:check-empty-login', () => {
      if (!document.hidden || navigator.userActivation.hasBeenActive) return
      const form = document.querySelector('dialog[open] form.auth-card')
      if (form?.querySelector('#login-email')?.value === '' &&
          form.querySelector('#login-password')?.value === '' &&
          form.querySelector('#login-server')?.value === location.origin &&
          form.querySelector('button[type=submit]:enabled') &&
          !form.querySelector('[role=alert]')) ipcRenderer.send('desktop:empty-login')
    })
    contextBridge.exposeInMainWorld('desktopLoginServers', {
      pick: (x, y) => navigator.userActivation.isActive
        ? ipcRenderer.invoke('desktop:pick-login-server', x, y) : Promise.resolve('cancel'),
      connect: address => navigator.userActivation.isActive
        ? ipcRenderer.invoke('desktop:connect-login-server', address) : Promise.resolve(false),
    })
  }
}
if (directDocument) {
  contextBridge.exposeInMainWorld('desktopLocalHost', {
    describe: () => ipcRenderer.invoke('desktop:local-describe'),
    open: () => ipcRenderer.invoke('desktop:local-open'),
    send: (id, data) => ipcRenderer.invoke('desktop:local-send', id, data),
    close: id => ipcRenderer.send('desktop:local-close', id),
    subscribe: receive => {
      const listener = (_event, id, data) => receive(id, data)
      ipcRenderer.on('desktop:local-data', listener)
      return () => ipcRenderer.removeListener('desktop:local-data', listener)
    },
  })
} else if (location.protocol === 'file:' && location.pathname.endsWith('/index.html')) {
  contextBridge.exposeInMainWorld('desktopClient', {
    status: () => ipcRenderer.invoke('desktop:home-status'),
    openThisComputer: () => ipcRenderer.invoke('desktop:open-this-computer'),
    openConsole: () => ipcRenderer.invoke('desktop:home-console'),
    connect: address => ipcRenderer.invoke('desktop:connect-remote', address),
    settings: () => openSettings(),
  })
}
if (location.protocol === 'file:' || (!location.pathname.startsWith('/__dsh_console__/') && ipcRenderer.sendSync('desktop:is-console-origin'))) contextBridge.exposeInMainWorld('desktopShell', {
  openConsole: () => ipcRenderer.invoke('desktop:open-console'),
  returnHome: () => ipcRenderer.invoke('desktop:return-home'),
  openServerManager: () => openSettings(),
  connectionSettings: () => ipcRenderer.invoke('desktop:connection-settings'),
  serviceHealth: () => ipcRenderer.invoke('desktop:service-health'),
  openSetupGuide: addComputer => ipcRenderer.invoke('desktop:setup-guide', addComputer === true),
  openSettingsMenu: () => ipcRenderer.invoke('desktop:settings-menu'),
  getServerInfo: () => ipcRenderer.invoke('desktop:server-info'),
  getClientConnections: () => ipcRenderer.invoke('desktop:client-connections'),
  getAboutInfo: () => ipcRenderer.invoke('desktop:about'),
  ...(settingsDocument && process.isMainFrame ? {
    setDshPaused: paused => ipcRenderer.invoke('desktop:set-dsh-paused', paused),
    getManagedHosts: () => ipcRenderer.invoke('desktop:managed-hosts'),
    openThisComputer: () => ipcRenderer.invoke('desktop:open-this-computer'),
    openManagedComputer: (section, action) => ipcRenderer.invoke('desktop:open-managed-computer', section, action),
    getHostSharing: () => ipcRenderer.invoke('desktop:host-sharing'),
    changeHostSharing: (action, target) => ipcRenderer.invoke('desktop:change-host-sharing', action, target),
    setClaudeDesktop: (action, token) => ipcRenderer.invoke('desktop:set-claude-desktop', action, token),
    removeManagedHost: target => ipcRenderer.invoke('desktop:remove-managed-host', target),
    getServerEndpoints: () => ipcRenderer.invoke('desktop:list-endpoints'),
    forgetServerEndpoint: origin => ipcRenderer.invoke('desktop:forget-endpoint', origin),
    getUpdateState: () => ipcRenderer.invoke('desktop:update-state'),
    onUpdateState: callback => {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('desktop:update-state', listener)
      return () => ipcRenderer.removeListener('desktop:update-state', listener)
    },
    checkForUpdates: () => ipcRenderer.invoke('desktop:check-for-updates'),
    setAutoDownload: enabled => ipcRenderer.invoke('desktop:set-auto-download', enabled),
    downloadUpdate: version => ipcRenderer.invoke('desktop:download-update', version),
    installUpdate: version => ipcRenderer.invoke('desktop:install-update', version),
    openUpdateRelease: () => ipcRenderer.invoke('desktop:open-update-release'),
  } : {}),
  getServerPassword: () => ipcRenderer.invoke('desktop:server-password'),
  configureServer: config => ipcRenderer.invoke('desktop:server-configure', config),
  toggleServer: enabled => ipcRenderer.invoke('desktop:toggle-server', enabled),
  /** @returns {Promise<object>} desktop status snapshot (ports, paths, phase) */
  getStatus: () => ipcRenderer.invoke('desktop:get-status'),
  /** Copy the console address to the clipboard. */
  copyAddress: () => ipcRenderer.invoke('desktop:copy-address'),
  /** Restart the embedded Relay Server + Web console. */
  restartServices: () => ipcRenderer.invoke('desktop:restart-services'),
  /** Open the userData folder (credentials/state/logs). */
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data'),
  /** Open the logs folder. */
  openLogsFolder: () => ipcRenderer.invoke('desktop:open-logs'),
  /** Capture the window content to a PNG under userData/captures (verification/diagnostics). */
  captureWindow: () => ipcRenderer.invoke('desktop:capture-window'),
  /** Embedded Host ("本机 Agent") status/backends. */
  getHostStatus: () => ipcRenderer.invoke('desktop:host-status'),
  ...((directDocument || (localConsole && !location.search)) && process.argv.includes('--xw-open-shared-dsh') ? {
    openSharedDsh: hostId => ipcRenderer.invoke('desktop:open-shared-dsh', hostId),
  } : {}),
  ...((directDocument || (localConsole && !location.search)) && process.argv.includes('--xw-open-codex-thread') ? {
    openCodexThread: (hostId, threadId) => ipcRenderer.invoke('desktop:open-codex-thread', hostId, threadId),
  } : {}),
  /** Retry starting the embedded Host from settings. */
  retryHost: () => ipcRenderer.invoke('desktop:host-retry'),
  /** Open the embedded Host log file. */
  openHostLog: () => ipcRenderer.invoke('desktop:host-open-log'),
  openHostProcessLog: () => ipcRenderer.invoke('desktop:host-open-log', true),
  openPairingWindow: () => ipcRenderer.invoke('desktop:open-pairing'),
  pairingQr: address => ipcRenderer.invoke('desktop:pairing-qr', address),
  connectAddress: (address, discardDrafts) => ipcRenderer.invoke('desktop:connect-remote', address, discardDrafts === true),
  showMainWindow: () => ipcRenderer.invoke('desktop:show-window'),
  onSettingsSection: callback => ipcRenderer.on('desktop:settings-section', (_event, section) => callback(section)),
  /** Copy arbitrary text to the system clipboard (pairing/code UI). */
  copyText: text => ipcRenderer.invoke('desktop:copy-text', text),
  /** Quit the app gracefully (stops the embedded processes). */
  quitApp: () => ipcRenderer.invoke('desktop:quit'),
})
