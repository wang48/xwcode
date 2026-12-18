import { useEffect, useId, useState } from 'react'
import { IconArrowUpRight, IconServer, IconTrash } from './icons'
import { changeBookmark, readBookmarks, serverOrigin, subscribeLoginHistory } from './login-history'
import { nativeMobileShell } from './pwa'
import { openNativeServers } from './native-navigation'

// Each Web installation owns its bookmarks. Opening another origin separately
// preserves the active chat and lets the destination use its own login.
function BrowserEndpoints({ current }: { current?: string }) {
  const [saved, setSaved] = useState(readBookmarks)
  const [address, setAddress] = useState('')
  const [error, setError] = useState('')
  const field = useId()
  useEffect(() => subscribeLoginHistory(() => setSaved(readBookmarks())), [])

  function change(address: string, add: boolean) {
    try {
      changeBookmark(address, add)
      setError('')
      if (add) setAddress('')
    } catch {
      setError('浏览器未能保存服务器列表，请检查站点存储设置。')
    }
  }

  return <div className="endpoint-bookmarks">
    <ul aria-label="已保存的服务器">
      {saved.filter(origin => origin !== current).map(origin => <li key={origin}>
        <a href={origin} target="_blank" rel="noopener noreferrer" title={'在新标签页打开 ' + origin}>
          <span>{origin}</span><IconArrowUpRight size={15} />
        </a>
        <button type="button" className="icon-btn" aria-label={'移除 ' + origin} onClick={() => change(origin, false)}>
          <IconTrash size={15} />
        </button>
      </li>)}
    </ul>
    <form onSubmit={event => {
      event.preventDefault()
      const origin = serverOrigin(address)
      if (!origin) setError('请输入完整的 HTTP 或 HTTPS 服务地址和端口。')
      else if (origin === current) setError('已连接到这个服务器。')
      else change(origin, true)
    }}>
      <label htmlFor={field}>添加服务器</label>
      <div className="endpoint-address-input"><input id={field} type="text" inputMode="url" autoComplete="url"
        value={address} placeholder="http://192.168.1.10:8080" spellCheck={false}
        onChange={event => { setAddress(event.target.value); setError('') }} />
        <button type="submit" className="btn-ghost" disabled={!address.trim()}>保存</button></div>
    </form>
    {error && <p className="endpoint-error" role="alert">{error}</p>}
  </div>
}

export function ServerEndpoints({ current }: { current?: string }) {
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const editor = useId()
  const settings = window.desktopSettings
  const native = nativeMobileShell()
  return <section className="endpoint-picker" aria-label="服务器连接">
    <div className="endpoint-current">
      {current && <><IconServer size={16} /><span>
        <small>当前服务器</small><strong title={current}>{current}</strong>
      </span></>}
      <button type="button" className="link-btn" aria-expanded={settings || native ? undefined : expanded}
        aria-controls={settings || native || !expanded ? undefined : editor}
        onClick={async () => {
          if (native) { openNativeServers(); return }
          if (!settings) { setExpanded(!expanded); return }
          try { setFailed(false); await settings.open('endpoints') } catch { setFailed(true) }
        }}>{current ? '切换服务器' : '管理服务器'}</button>
    </div>
    {failed && <p className="endpoint-error" role="alert">无法打开服务器设置，请重试。</p>}
    {!settings && expanded && <div id={editor}><BrowserEndpoints current={current} /></div>}
  </section>
}
