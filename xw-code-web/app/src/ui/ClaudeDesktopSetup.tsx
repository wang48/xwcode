import { useLayoutEffect, useRef, useState } from 'react'
import type { HostRuntimeCapabilities } from '../lib/types'
import { IconChevronRight } from './icons'

type HostStatus = Awaited<ReturnType<NonNullable<Window['desktopShell']>['getHostStatus']>>

function localSetup(hostId: string, status?: HostStatus) {
  return status?.localHost && status.hostDeviceId === hostId
    ? { hostId, setup: status.claudeDesktopSetup, section: status.localHostSection ?? 'hosts' }
    : undefined
}

// A shortcut to trusted settings, never a grant. Recheck the device on click
// because the local Host can change while the user is reading the transcript.
export function useLocalClaudeSetup(hostId: string) {
  const desktop = window.desktopShell
  const settings = window.desktopSettings
  const [local, setLocal] = useState<ReturnType<typeof localSetup>>()
  const generation = useRef(0)
  useLayoutEffect(() => {
    if (!desktop?.getHostStatus || !settings?.open) return
    let revision = 0
    let timer: number | undefined
    const read = async (attempts: number) => {
      window.clearTimeout(timer)
      const current = ++revision
      const status = await desktop.getHostStatus().catch(() => undefined)
      if (current !== revision) return
      setLocal(localSetup(hostId, status))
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
      generation.current++
      unsubscribe?.()
      revision++
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [desktop, settings, hostId])

  if (!desktop || !settings || local?.hostId !== hostId) return
  return { setup: local.setup, async open() {
    // Switching sources can unmount the notice while either IPC is pending.
    // A late reply must not close the form that replaced it.
    const request = generation.current
    try {
      const current = localSetup(hostId, await desktop.getHostStatus())
      if (generation.current !== request) return false
      if (!current) {
        setLocal(undefined)
        throw new Error('电脑已切换，请在原电脑上查看设置。')
      }
      if (await settings.open(current.section) === false) throw new Error('设置未打开。')
      return generation.current === request
    } catch (error) {
      if (generation.current !== request) return false
      throw error
    }
  } }
}

export function ClaudeDesktopSetup({ hostId, checked, inDetails, capabilities, onError }: {
  hostId: string
  checked?: boolean
  inDetails?: boolean
  capabilities?: HostRuntimeCapabilities
  onError: (message: string) => void
}) {
  const local = useLocalClaudeSetup(hostId)
  if (!local?.setup || (!inDetails && local.setup === 'enabled' && !checked)) return null
  const verified = capabilities?.hostDeviceId === hostId && capabilities.claudeDesktop === 'supported'
  const mode = !verified ? '已启用' : capabilities.claudeInput !== 'supported' ? '仅查看'
    : capabilities.claudeDesktopText === 'supported' ? '可文字续聊' : '已启用'
  const label = { off: '未启用', unavailable: '暂不可用', enabled: inDetails ? mode : '暂无会话' }[local.setup]
  return <button type="button" className="claude-desktop-setup" data-testid={inDetails ? 'host-claude-desktop' : 'claude-desktop-setup'}
    title="打开这台电脑的 Claude 桌面端设置"
    onClick={() => void local.open().catch(() => onError('无法打开「我的电脑」，请稍后重试。'))}>
    <span>Claude 桌面端</span><small>{label}</small>
    <span>{inDetails ? '管理' : local.setup === 'off' ? '去设置' : '查看设置'}<IconChevronRight size={12} /></span>
  </button>
}
