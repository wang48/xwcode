import type { ConnectionState } from '../lib/types'
import { CONNECTION_LABEL } from './host-connection'
import { previewInstance } from './instance'
import { IconChevronDown, IconMonitor } from './icons'

interface Props {
  placement: 'rail' | 'toolbar' | 'chat'
  label: string
  description: string
  connection?: ConnectionState
  statusLabel?: string
  open: boolean
  busy?: boolean
  onClick: () => void
}

export function HostMenuButton({ placement, label, statusLabel, description, connection, open, busy, onClick }: Props) {
  const status = statusLabel ?? (connection && CONNECTION_LABEL[connection])
  const accessibleLabel = [previewInstance && '预览实例', description, status].filter(Boolean).join(' · ')
  return <button type="button" data-testid="host-menu" data-placement={placement}
    className={placement === 'toolbar' ? 'host-btn' : placement === 'rail' ? 'rail-button host-icon-button' : 'host-icon-button'}
    title={accessibleLabel} aria-label={accessibleLabel} aria-haspopup="dialog" aria-expanded={open} aria-busy={busy || undefined}
    onClick={onClick}>
    <span className="host-menu-icon">
      <IconMonitor size={placement === 'toolbar' ? 16 : 19} />
      {connection && <span className="host-menu-state connection-indicator" data-testid={placement === 'rail' ? 'host-connection-state' : 'connection-state'} data-state={connection} role="status">
        <span className="state-dot" aria-hidden="true" /><span className="sr-only">{status}</span>
      </span>}
    </span>
    {placement === 'rail' && <span className="sr-only">主机</span>}
    {placement === 'toolbar' && <><span className="host-btn-name">{previewInstance && '预览 · '}{label}</span><IconChevronDown className="chev" size={13} /></>}
  </button>
}
