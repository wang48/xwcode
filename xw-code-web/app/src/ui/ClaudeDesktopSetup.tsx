import { useEffect, useState } from 'react'
import { IconChevronRight } from './icons'

// This is a shortcut to trusted settings. It never grants access and is not
// a catalog row (so it cannot be selected, pinned, archived or exported).
export function ClaudeDesktopSetup({ hostId, checked, inDetails, onError }: {
  hostId: string
  checked?: boolean
  inDetails?: boolean
  onError: (message: string) => void
}) {
  const desktop = window.desktopShell
  const settings = window.desktopSettings
  const [local, setLocal] = useState<{ setup: 'off' | 'unavailable' | 'enabled'; section: string }>()
  useEffect(() => {
    if (!desktop?.getHostStatus || !settings?.open) return
    let revision = 0
    let timer: number | undefined
    const read = async (attempts: number) => {
      window.clearTimeout(timer)
      const current = ++revision
      const status = await desktop.getHostStatus().catch(() => undefined)
      if (current !== revision) return
      setLocal(status?.localHost && status.hostDeviceId === hostId && status.claudeDesktopSetup
        ? { setup: status.claudeDesktopSetup, section: status.localHostSection ?? 'hosts' } : undefined)
      // The workspace can connect before the embedded Host's first health check.
      if (status?.localHost && !status.hostOnline && attempts > 0) {
        timer = window.setTimeout(() => void read(attempts - 1), 1000)
      }
    }
    const refresh = () => void read(5)
    refresh()
    window.addEventListener('focus', refresh)
    const unsubscribe = settings.onVisibilityChange?.(section => {
      if (section === null) refresh()
    })
    return () => {
      unsubscribe?.()
      revision++
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [desktop, settings, hostId])

  if (!settings || !local || (!inDetails && local.setup === 'enabled' && !checked)) return null
  const label = { off: '未启用', unavailable: '暂不可用', enabled: inDetails ? '已启用' : '暂无会话' }[local.setup]
  return <button type="button" className="claude-desktop-setup" data-testid={inDetails ? 'host-claude-desktop' : 'claude-desktop-setup'}
    title="打开这台电脑的 Claude 桌面端设置"
    onClick={() => void settings.open(local.section).catch(() => onError('无法打开「我的电脑」，请稍后重试。'))}>
    <span>Claude 桌面端</span><small>{label}</small>
    <span>{inDetails ? '管理' : local.setup === 'off' ? '去设置' : '查看设置'}<IconChevronRight size={12} /></span>
  </button>
}
