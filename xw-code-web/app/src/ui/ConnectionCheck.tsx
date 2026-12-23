import { useEffect, useState } from 'react'
import { readServerHealth } from '../lib/server-health'

interface Status { relay: string; lan: string }

export function ConnectionCheck({ server }: { server: string }) {
  const [open, setOpen] = useState(false)
  const [attempt, retry] = useState(0)
  const [status, setStatus] = useState<Status>()
  useEffect(() => {
    if (!open) return
    let active = true
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 4500)
    setStatus(undefined)
    async function check() {
      try {
        const address = new URL(server || location.origin)
        if (address.origin !== location.origin) {
          if (active) setStatus({ relay: '请在目标服务器的页面上检查', lan: '在电脑的「扫码连接」中查看' })
          return
        }
        const lan = await readServerHealth(address.origin, controller.signal)
        if (active) setStatus({ relay: '可访问', lan: lan === 'enabled' ? '已允许' : lan === 'disabled' ? '仅限本机' : '请在服务器上确认' })
      } catch {
        if (active) setStatus({ relay: '无法确认，请检查服务和网络', lan: '在电脑的「扫码连接」中查看' })
      }
    }
    void check()
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [open, server, attempt])
  return <details className="login-check" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>连接前检查</summary>
    {open && <div aria-live="polite" aria-busy={!status}>
      <dl><div><dt>服务器</dt><dd>{status?.relay ?? '检查中…'}</dd></div>
        <div><dt>局域网访问</dt><dd>{status?.lan ?? '检查中…'}</dd></div></dl>
      <button type="button" className="link-btn" disabled={!status} onClick={() => retry(n => n + 1)}>重新检查</button>
    </div>}
  </details>
}
