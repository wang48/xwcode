import type { PromptDrafts } from './prompt-draft'
import { nativeMobileShell } from './pwa'

declare global {
  interface Window {
    xwNativePendingDrafts?: boolean
    xwNativeNavigation?: (back: boolean) => 'handled' | 'clean' | 'confirm'
  }
}

// New wrappers also guard system Back, app shortcuts and direct scheme links.
// Old WKWebViews have no JS dialog delegate, so confirm in the document there.
export function openNativeServers(address?: string) {
  const command = 'xwcode://servers' + (address ? '?address=' + encodeURIComponent(address) : '')
  if (window.xwNativeNavigation || window.xwNativePendingDrafts === false) return location.assign(command)
  if (document.getElementById('native-leave')) return
  const dialog = document.createElement('dialog')
  dialog.id = 'native-leave'
  dialog.className = 'about-dialog'
  dialog.innerHTML = `<article><header><h2>离开当前服务器？</h2></header>
    <p>离开会丢失未发送的文字、图片和其他草稿。</p>
    <button class="btn-ghost" type="button">取消</button>
    <button class="btn-primary" type="button">放弃草稿并离开</button></article>`
  dialog.setAttribute('aria-label', '离开当前服务器？')
  const [cancel, leave] = dialog.querySelectorAll('button')
  cancel.onclick = () => dialog.close()
  leave.onclick = () => { dialog.close(); location.assign(command) }
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  dialog.showModal()
}

export function watchNativeDrafts(drafts: PromptDrafts, isMock: boolean) {
  if (!nativeMobileShell()) return
  // Older Android shells go straight to the picker when canGoBack() is false.
  // Keep a same-document entry while a draft exists in those shells only.
  let armed = false
  function armBack() {
    if (armed || window.xwNativeNavigation || !/Android/.test(navigator.userAgent)) return
    try {
      history.pushState(history.state, '')
      armed = true
    } catch { /* History may be unavailable during navigation. */ }
  }
  const stop = drafts.watchPending(pending => {
    window.xwNativePendingDrafts = pending
    if (pending) armBack()
  })
  function back() {
    if (!armed) return
    armed = false
    if (!window.xwNativePendingDrafts || window.xwNativeNavigation) return
    armBack()
    const dialog = document.getElementById('native-leave') as HTMLDialogElement | null
    if (dialog) dialog.close()
    else openNativeServers()
  }
  // The login form can also switch origins while a previous account is suspended.
  function submit(event: SubmitEvent) {
    if (isMock || window.xwNativeNavigation || !window.xwNativePendingDrafts || !(event.target instanceof HTMLFormElement)) return
    const field = event.target.querySelector<HTMLInputElement>('#login-server')
    if (!field || field.disabled) return
    let url: URL
    try { url = new URL(field.value) } catch { return }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin === location.origin) return
    event.preventDefault()
    event.stopImmediatePropagation()
    openNativeServers(url.origin)
  }
  window.addEventListener('popstate', back)
  document.addEventListener('submit', submit, true)
  return () => {
    stop()
    delete window.xwNativePendingDrafts
    window.removeEventListener('popstate', back)
    document.removeEventListener('submit', submit, true)
  }
}
