import { useEffect, useState } from 'react'
import { IconDownload, IconInfo, IconRefresh } from './icons'

interface Props {
  compact: boolean
  onError(error: unknown): void
}

export function DesktopUpdateButton({ compact, onError }: Props) {
  const [state, setState] = useState<DesktopUpdateState>({ phase: 'idle' })
  const [confirming, setConfirming] = useState<DesktopUpdateState['phase']>()
  // The main process replays the current transfer when the sidebar is toggled.
  useEffect(() => window.desktopChrome?.onUpdate?.(setState), [])

  const { phase, latestVersion, percent } = state
  if (phase === 'idle') return null
  const action = phase === 'available' || phase === 'ready'
  const progress = phase === 'downloading' && percent != null ? `${percent}%` : ''
  const label = {
    available: '下载更新',
    downloading: '下载中',
    ready: '重启并更新',
    installing: '正在更新',
    error: '更新失败',
    manual: '查看更新',
  }[phase]
  const Icon = phase === 'ready' || phase === 'installing' ? IconRefresh :
    phase === 'error' || phase === 'manual' ? IconInfo : IconDownload
  const details = !action && phase !== 'installing'
  const title = [label, progress, latestVersion && 'XW Code ' + latestVersion, details && '查看详情'].filter(Boolean).join(' · ')

  async function activate() {
    try {
      if (action && latestVersion && window.desktopChrome?.requestUpdate) {
        setConfirming(phase)
        await window.desktopChrome.requestUpdate(phase, latestVersion)
      } else {
        await window.desktopSettings?.open('about')
      }
    } catch (error) {
      onError(error)
    } finally {
      setConfirming(undefined)
    }
  }
  return (
    <button className={compact ? 'desktop-update rail-button' : 'desktop-update sidebar-update'}
      type="button" title={title} aria-label={title} data-phase={phase}
      disabled={phase === 'installing' || confirming === phase} onClick={() => void activate()}>
      {compact && progress ? <span className="rail-update-progress">{progress}</span> : <Icon size={18}/>}
      {!compact && <>
        <span>{label}</span>
        <small>{progress || (latestVersion && 'v' + latestVersion)}</small>
      </>}
    </button>
  )
}
