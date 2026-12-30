import './browser-validation'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createDesktopClient, createRemoteClient } from './lib/index.js'
import './styles/index.css'
import { App, StartupError } from './ui/App'
import { errorMessage } from './ui/errors'
import { instanceTitle } from './ui/instance'
import { MockRemoteClient } from './ui/mock-client'
import { applyTheme, readInitialTheme } from './ui/theme'
import type { RemoteClient } from './lib/types.js'

// Apply the theme before the first render to avoid a light/dark flash.
applyTheme(readInitialTheme())
document.title = instanceTitle

const container = document.getElementById('root')
if (container === null) throw new Error('missing #root')

const params = new URLSearchParams(window.location.search)
const isMock = params.get('mock') === '1'

if (import.meta.env.PROD && !isMock && !('desktopClient' in window) && !window.desktopSettings
  && window.isSecureContext && /^https?:$/.test(location.protocol) && 'serviceWorker' in navigator) {
  // Registration can fail in private browsing or when a service is upgraded mid-load.
  // The regular web client works without an offline shell.
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(error => {
    console.warn('XW Code 离线缓存未启用', error)
  })
}

const root = createRoot(container)

let client: RemoteClient | undefined
let fatal: string | undefined

if (isMock) {
  client = new MockRemoteClient()
} else {
  try {
    client = window.desktopLocalHost ? createDesktopClient(window.desktopLocalHost) : createRemoteClient()
  } catch (error) {
    fatal = errorMessage(error, '传输层尚未就绪')
  }
}

window.addEventListener('pagehide', event => {
  if (!event.persisted) client?.dispose()
})

if (client === undefined) {
  root.render(
    <StrictMode>
      <StartupError message={fatal ?? '未知错误'} />
    </StrictMode>,
  )
} else {
  const activeClient = client
  // Diagnostics hook used by the E2E scripts (not referenced by UI code).
  ;(window as unknown as Record<string, unknown>).__dshClient = activeClient
  root.render(
    <StrictMode>
      <App client={activeClient} isMock={isMock} />
    </StrictMode>,
  )
}
