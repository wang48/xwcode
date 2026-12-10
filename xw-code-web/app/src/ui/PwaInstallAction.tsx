import { useId, useRef, useState, useSyncExternalStore } from 'react'
import { isDialogBackdrop } from './dialog-backdrop'
import { IconDownload, IconX } from './icons'
import { dismissInstallNotice, installNoticeDismissed, installState, iosBrowser, promptInstall, subscribeInstall } from './pwa'

type Placement = 'login' | 'workspace' | 'rail' | 'toolbar' | 'settings'

function installHelp(state: ReturnType<typeof installState>) {
  if (state === 'insecure') return '局域网 HTTP 地址无法触发浏览器的 PWA 安装提示。请用这台服务器受信任的 HTTPS 地址重新打开网页，再点「安装 XW Code」。'
  if (iosBrowser()) return '点浏览器的「分享」→「添加到主屏幕」，然后点「添加」。如看到「作为网页 App 打开」，请保持开启。找不到该选项时，可用 Safari 打开此地址。'
  if (navigator.vendor === 'Apple Computer, Inc.') return '在支持此功能的 Safari 中，打开「文件」菜单并选择「添加到程序坞」。'
  return '查看地址栏的安装图标，或在浏览器菜单中查找「安装应用」或「添加到主屏幕」。如果没有安装选项，可用 Chrome 或 Edge 打开此网页。'
}

export function PwaInstallAction({ placement }: { placement: Placement }) {
  const state = useSyncExternalStore(subscribeInstall, installState)
  const dismissed = useSyncExternalStore(subscribeInstall, installNoticeDismissed)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [promptFailed, setPromptFailed] = useState(false)
  if ('desktopClient' in window || window.desktopSettings) return null
  if (state === 'installed' || state === 'standalone') {
    if (placement !== 'settings') return null
    return <p>{state === 'standalone' ? '已在独立窗口打开。' : '已安装 XW Code。'}</p>
  }

  const native = state === 'native' || state === 'prompting'
  if (placement === 'workspace' && dismissed) return null
  if (placement === 'settings' && !native) return <p>{installHelp(state)}</p>
  const label = state === 'prompting' ? '等待浏览器确认…' : '安装 XW Code'
  const notice = !dismissed && (placement === 'workspace' || placement === 'login')
  const className = { login: 'link-btn', workspace: 'link-btn', rail: 'rail-button', toolbar: 'icon-btn mobile-more-button', settings: 'btn-ghost' }[placement]
  async function install() {
    if (state !== 'native') {
      setPromptFailed(false)
      dialog.current?.showModal()
      return
    }
    try {
      dialog.current?.close()
      await promptInstall()
    } catch {
      // The browser may have already consumed the offer via the address bar.
      setPromptFailed(true)
      dialog.current?.showModal()
    }
  }

  const action = <button className={className + ' pwa-install-action'} type="button" data-testid={'pwa-install-' + placement}
      aria-label={label} title={label} aria-haspopup="dialog" disabled={state === 'prompting'} onClick={() => void install()}>
      {notice ? (native ? '安装' : '查看步骤') : <>
        <IconDownload size={17} />
        {(placement === 'login' || placement === 'settings') && <span>{label}</span>}
        {placement === 'toolbar' && <span>安装</span>}
      </>}
    </button>
  return <>
    {notice ? <aside className="pwa-install-notice" data-testid="pwa-install-notice" aria-labelledby={titleId + '-notice'}>
      <div className="pwa-notice-copy">
        <strong id={titleId + '-notice'}>安装 XW Code</strong>
        <span>{state === 'insecure' ? '请用 HTTPS 地址打开此页后安装。'
          : state === 'ios' ? '从分享菜单添加到主屏幕。' : '从桌面或主屏幕直接打开会话。'}</span>
      </div>
      {action}
      <button type="button" className="icon-btn" aria-label="关闭安装提示" onClick={dismissInstallNotice}><IconX size={16} /></button>
    </aside> : action}
    <dialog ref={dialog} className="about-dialog pwa-install-guide" aria-labelledby={titleId}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
      onClose={event => event.stopPropagation()} onCancel={event => event.stopPropagation()}
      onClick={event => { if (isDialogBackdrop(event)) event.currentTarget.close() }}>
      <article>
        <header><h2 id={titleId}>安装 XW Code</h2>
          <button className="icon-btn" type="button" aria-label="关闭安装指引" onClick={() => dialog.current?.close()}><IconX size={18} /></button>
        </header>
        {promptFailed && <p role="status">浏览器的安装提示已失效。</p>}
        {state === 'native'
          ? <button type="button" className="btn-primary" onClick={() => void install()}>安装应用</button>
          : <p>{installHelp(state)}</p>}
      </article>
    </dialog>
  </>
}
