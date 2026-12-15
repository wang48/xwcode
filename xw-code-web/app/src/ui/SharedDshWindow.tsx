import { useEffect, useRef, useState } from 'react'
import { errorMessage } from './errors'
import { IconArrowUpRight } from './icons'

const description = '复用 XW Code 内置的 DSH。在共享窗口选择同一会话，即可在两边继续。若独立 DSH 未显示新会话或仍占用输入权，请等任务结束后完全退出独立 DSH，再重新打开。'

// Both entry points share the same local capability check and in-flight open.
export function useSharedDshWindow(hostId: string | undefined, onError: (message: string) => void) {
  const desktop = window.desktopShell
  const [availableHost, setAvailableHost] = useState<string>()
  const [opening, setOpening] = useState(false)
  const attempt = useRef<object | null>(null)
  useEffect(() => {
    setAvailableHost(undefined)
    setOpening(false)
    if (!hostId || !desktop?.openSharedDsh) return
    let revision = 0
    let timer: number | undefined
    const refresh = async (retries: number) => {
      window.clearTimeout(timer)
      const read = ++revision
      const status = await desktop.getHostStatus().catch(() => undefined)
      if (read !== revision) return
      const local = status?.hostDeviceId === hostId
      setAvailableHost(local && status.sharedDsh ? hostId : undefined)
      // The local Host can connect just before its Web endpoint is ready.
      if (local && !status.sharedDsh && retries > 0) {
        timer = window.setTimeout(() => void refresh(retries - 1), 1000)
      }
    }
    const check = () => void refresh(3)
    check()
    window.addEventListener('focus', check)
    return () => {
      revision++
      window.clearTimeout(timer)
      attempt.current = null
      window.removeEventListener('focus', check)
    }
  }, [desktop, hostId])

  if (!hostId || availableHost !== hostId || !desktop?.openSharedDsh) return null
  const open = async () => {
    if (attempt.current) return
    const current = {}
    attempt.current = current
    setOpening(true)
    try {
      await desktop.openSharedDsh!(hostId)
    } catch (cause) {
      if (attempt.current === current) onError(errorMessage(cause, '无法打开共享 DSH 窗口，请检查本机 DSH 是否可用。'))
    } finally {
      if (attempt.current === current) {
        attempt.current = null
        setOpening(false)
      }
    }
  }
  return <button type="button" className="shared-dsh-window" data-testid="open-shared-dsh"
    aria-label="打开共享 DSH 窗口" aria-description={description} title={description}
    disabled={opening} aria-busy={opening} onClick={() => void open()}>
    <span>打开共享 DSH 窗口</span><IconArrowUpRight size={16} />
  </button>
}
