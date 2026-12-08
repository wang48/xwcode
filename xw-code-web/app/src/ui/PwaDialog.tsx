import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AccountInfo, RemoteClient } from '../lib/types'
import { isDialogBackdrop } from './dialog-backdrop'
import { IconSmartphone, IconX } from './icons'
import { iosBrowser, standalone } from './pwa'
import { PwaInstallAction } from './PwaInstallAction'

function applicationKey(encoded: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
}

function sameKey(subscription: PushSubscription, key: Uint8Array) {
  const previous = subscription.options.applicationServerKey
  return previous !== null && previous.byteLength === key.length && new Uint8Array(previous).every((byte, i) => byte === key[i])
}

function message(error: unknown) {
  if (error instanceof DOMException && error.name === 'NotAllowedError') return '通知权限尚未开启，可在系统或浏览器设置中允许通知。'
  return error instanceof Error ? error.message : '无法设置通知，请重试。'
}

export function PwaDialog({ client, account, onClose }: { client: RemoteClient; account?: AccountInfo; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  const [configuration, setConfiguration] = useState<{ publicKey: string; enabled: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const unavailable = !window.isSecureContext ? '请使用受信任的 HTTPS 地址开启任务通知。'
    : iosBrowser() && !standalone() ? '从主屏幕打开 XW Code 后即可设置通知（iOS 16.4 及以上）。'
    : !('Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window) ? '当前浏览器不支持 Web Push。'
    : !account ? '登录后即可设置任务通知。'
    : account.serverUrl !== location.origin ? '请打开当前服务器自己的网页以订阅通知。'
    : ''
  useEffect(() => {
    if (unavailable || !client.pushSettings) return
    let active = true
    setError('')
    setConfiguration(undefined)
    void (async () => {
      const registration = await navigator.serviceWorker.getRegistration()
      if (!registration?.active) throw new Error('通知组件尚未就绪，请刷新页面后重试。')
      const [config, subscription] = await Promise.all([client.pushSettings!(), registration.pushManager.getSubscription()])
      if (active) setConfiguration({ publicKey: config.publicKey, enabled: !!subscription && config.subscribed && sameKey(subscription, applicationKey(config.publicKey)) })
    })().catch(cause => { if (active) setError(message(cause)) })
    return () => { active = false }
  }, [client, unavailable, revision])

  async function toggleNotifications() {
    if (!configuration || !client.setPushSubscription || busy) return
    const deviceId = client.getDeviceId?.()
    setBusy(true)
    setError('')
    try {
      // iOS requires this permission request directly in the tap handler.
      if (!configuration.enabled && await Notification.requestPermission() !== 'granted') {
        throw new DOMException('Notifications are disabled', 'NotAllowedError')
      }
      const registration = await navigator.serviceWorker.getRegistration()
      if (!registration?.active) throw new Error('通知组件尚未就绪，请刷新页面后重试。')
      let subscription = await registration.pushManager.getSubscription()
      const checkAccount = () => {
        if (!deviceId || client.getDeviceId?.() !== deviceId || client.getAccount()?.account !== account?.account) throw new Error('账号已切换，请重新打开通知设置。')
      }
      checkAccount()
      if (configuration.enabled) {
        await client.setPushSubscription(null)
        await subscription?.unsubscribe()
      } else {
        const key = applicationKey(configuration.publicKey)
        if (subscription && !sameKey(subscription, key)) {
          await subscription.unsubscribe()
          subscription = null
        }
        subscription ??= await registration.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: key})
        checkAccount()
        await client.setPushSubscription(subscription.toJSON())
      }
      setConfiguration({ ...configuration, enabled: !configuration.enabled })
    } catch (cause) { setError(message(cause)) } finally { setBusy(false) }
  }

  return <dialog ref={dialog} className="about-dialog pwa-dialog" aria-labelledby="pwa-options-title" onClose={onClose}
    onClick={event => { if (isDialogBackdrop(event)) event.currentTarget.close() }}>
    <article>
      <header><IconSmartphone size={22}/><h2 id="pwa-options-title">安装与通知</h2>
        <button className="icon-btn" aria-label="关闭" onClick={() => dialog.current?.close()}><IconX size={18}/></button></header>
      <section><h3>主屏幕</h3>
        <PwaInstallAction placement="settings" />
      </section>
      <section><h3>任务通知</h3>
        <p>{unavailable || '当主机上的任务完成或等待批准时提醒我。点通知可打开对应会话。'}</p>
        {!unavailable && (configuration
          ? <button className="btn-ghost" disabled={busy} onClick={() => void toggleNotifications()}>{busy ? '正在保存…' : configuration.enabled ? '关闭任务通知' : '开启任务通知'}</button>
          : error ? <button className="btn-ghost" onClick={() => setRevision(n => n + 1)}>重试</button> : <p role="status">正在读取设置…</p>)}
      </section>
      {error && <p role="alert">{error}</p>}
    </article>
  </dialog>
}
