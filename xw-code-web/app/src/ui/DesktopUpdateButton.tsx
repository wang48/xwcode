import { useEffect, useState } from 'react'
import { IconDownloadCircleFilled, IconInfo, IconRefresh } from './icons'

export function DesktopUpdateButton({ onError }: { onError(error: unknown): void }) {
  const [state, setState] = useState<DesktopUpdateState>({ phase: 'idle' })
  const [pending, setPending] = useState<DesktopUpdateState['phase']>()
  useEffect(() => window.desktopChrome?.onUpdate?.(setState), [])

  const { phase, latestVersion, percent } = state
  if (phase === 'idle') return null
  const action = phase === 'available' || phase === 'ready'
  const progress = phase === 'downloading' && percent != null && Number.isFinite(percent)
    ? `${Math.max(0, Math.min(100, Math.round(percent)))}%` : ''
  const label = {
    available: '下载更新',
    downloading: '下载中',
    ready: '重启并更新',
    installing: '正在更新',
    error: '更新失败',
    manual: '查看更新',
  }[phase]
  const Icon = phase === 'ready' || phase === 'installing' ? IconRefresh :
    phase === 'error' || phase === 'manual' ? IconInfo : IconDownloadCircleFilled
  const details = !action && phase !== 'installing'
  const title = [label, progress, latestVersion && 'XW Code ' + latestVersion, details && '查看详情'].filter(Boolean).join(' · ')

  async function activate() {
    try {
      if (action && latestVersion && window.desktopChrome?.requestUpdate) {
        setPending(phase)
        await window.desktopChrome.requestUpdate(phase, latestVersion)
      } else {
        await window.desktopSettings?.open('about')
      }
    } catch (error) {
      onError(error)
    } finally {
      setPending(undefined)
    }
  }
  return (
    <button className="desktop-update rail-button"
      type="button" title={title} aria-label={title} data-phase={phase}
      aria-haspopup={phase === 'ready' ? 'dialog' : undefined}
      disabled={phase === 'installing' || pending === phase} onClick={() => void activate()}>
      {progress ? <span className="rail-update-progress">{progress}</span> : <Icon size={22}/>}
    </button>
  )
}
