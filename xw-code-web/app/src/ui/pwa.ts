import type { AccountInfo, RemoteHostInfo } from '../lib/types.js'

export interface ConversationTarget {
  hostId: string
  sessionId: string
  deviceId: string
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value)
}

export function conversationTarget(value: Partial<Record<keyof ConversationTarget, unknown>> | null): ConversationTarget | undefined {
  if (!value || !identifier(value.hostId) || !identifier(value.sessionId) || !identifier(value.deviceId)) return
  return { hostId: value.hostId, sessionId: value.sessionId, deviceId: value.deviceId }
}

export function launchTarget(hash: string) {
  if (!hash.startsWith('#conversation?')) return
  const args = new URLSearchParams(hash.slice('#conversation?'.length))
  return conversationTarget({ hostId: args.get('host'), sessionId: args.get('session'), deviceId: args.get('device') })
}

export function clearLaunchHash() {
  if (launchTarget(location.hash)) history.replaceState(history.state, '', location.pathname + location.search)
}

export function nativeMobileShell() {
  return /(?:^|\s)XWCodeMobile\/\d+(?:\.\d+)*(?:\s|$)/.test(navigator.userAgent)
}

export function standalone() {
  return window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true
    || nativeMobileShell()
}

interface InstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let installOffer: InstallPrompt | undefined
let installedHere = false
let prompting = false
const installChange = () => window.dispatchEvent(new Event('xw-install-change'))
const noticeKey = 'xw.pwa.installNoticeDismissed'
let dismissedWithoutStorage = false

export function installNoticeDismissed() {
  try { return dismissedWithoutStorage || localStorage.getItem(noticeKey) === '1' }
  catch { return dismissedWithoutStorage }
}

export function dismissInstallNotice() {
  try { localStorage.setItem(noticeKey, '1') }
  catch { dismissedWithoutStorage = true }
  installChange()
}

export function iosBrowser() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

export function installState() {
  if (standalone()) return 'standalone'
  if (installedHere) return 'installed'
  if (!window.isSecureContext) return 'insecure'
  if (prompting) return 'prompting'
  if (installOffer) return 'native'
  return iosBrowser() ? 'ios' : 'manual'
}

export function subscribeInstall(listener: () => void) {
  const display = window.matchMedia('(display-mode: standalone)')
  const onStorage = (event: StorageEvent) => { if (event.key === noticeKey || event.key === null) listener() }
  display.addEventListener('change', listener)
  window.addEventListener('xw-install-change', listener)
  window.addEventListener('storage', onStorage)
  return () => {
    display.removeEventListener('change', listener)
    window.removeEventListener('xw-install-change', listener)
    window.removeEventListener('storage', onStorage)
  }
}

// Keep Chromium's own promotion enabled as well as our user-initiated button.
window.addEventListener('beforeinstallprompt', event => {
  if (nativeMobileShell()) {
    event.preventDefault()
    return
  }
  if ('desktopClient' in window || window.desktopSettings) return
  const offer = event as InstallPrompt
  installOffer = offer
  installedHere = false
  installChange()
  // The browser can resolve its own prompt before our control is clicked.
  void offer.userChoice.then(choice => {
    if (installOffer !== offer) return
    installedHere = choice.outcome === 'accepted'
    installOffer = undefined
    installChange()
  }).catch(() => {
    if (installOffer === offer) {
      installOffer = undefined
      installChange()
    }
  })
})
window.addEventListener('appinstalled', () => {
  installOffer = undefined
  installedHere = true
  dismissInstallNotice()
})
export async function promptInstall() {
  const offer = installOffer
  if (!offer || prompting) return
  installOffer = undefined
  prompting = true
  installChange()
  try {
    await offer.prompt()
    const choice = await offer.userChoice
    if (choice.outcome === 'accepted') installedHere = true
  } finally {
    prompting = false
    installChange()
  }
}

function resumeKey(account: AccountInfo, device: string) {
  return JSON.stringify(['xw.pwa.resume.v1', account.serverUrl, account.account, device])
}

export function saveResume(account: AccountInfo, device: string, host?: RemoteHostInfo, sessionId?: string) {
  try {
    const key = resumeKey(account, device)
    if (host) localStorage.setItem(key, JSON.stringify({ host, sessionId }))
    else localStorage.removeItem(key)
  } catch { /* Storage is optional in private mode. */ }
}

export function readResume(account: AccountInfo, device: string) {
  try {
    const entry = JSON.parse(localStorage.getItem(resumeKey(account, device)) ?? 'null')
    const host = entry?.host
    if (!host || ![host.deviceId, host.identityKey, host.membershipId, host.name, host.platform].every(identifier)) return
    return { host: { ...host, online: false } as RemoteHostInfo, sessionId: identifier(entry.sessionId) ? entry.sessionId as string : undefined }
  } catch { return }
}

export async function discardLocalNotifications() {
  const registration = await navigator.serviceWorker?.getRegistration()
  if (!registration) return
  try {
    const subscription = await registration.pushManager?.getSubscription()
    await subscription?.unsubscribe()
  } finally {
    // A push provider outage must not leave the previous account's alerts on screen.
    for (const notification of await registration.getNotifications?.() ?? []) notification.close()
  }
}
