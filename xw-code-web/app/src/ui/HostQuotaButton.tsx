import { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { codexPlanWindow } from '../lib/account-quota'
import type { RemoteClient } from '../lib/types'
import { HostAccountQuota, quotaPercent, quotaWindowDuration, type QuotaProvider } from './AccountQuotaSection'
import { IconGauge } from './icons'
import { useAccountQuota } from './useAccountQuota'
import { useHostPopoverPosition } from './useHostPopoverPosition'
import { useToolPopup } from './useToolPopup'

export function HostQuotaButton({ client, hostName, beforeOpen }: {
  client: RemoteClient
  hostName: string | undefined
  beforeOpen?: () => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [provider, setProvider] = useState<QuotaProvider>()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const panelId = useId()
  useHostPopoverPosition(panel, open, trigger)
  useToolPopup(open, setOpen, false, trigger, panel)
  const quota = useAccountQuota(client, hostName === undefined ? undefined : 'codex')
  const allowance = codexPlanWindow(quota.result)
  const percent = allowance?.remainingPercent
  const percentLabel = percent === undefined ? '' : quotaPercent(percent)
  const windowLabel = allowance?.windowMinutes === 7 * 24 * 60 ? '每周额度' :
    [allowance?.label, quotaWindowDuration(allowance?.windowMinutes)].filter(Boolean).join(' · ')
  const allowanceLabel = allowance ? `Codex ${windowLabel}剩余 ${percentLabel}` : undefined
  const title = hostName === undefined ? '连接电脑后可查看用量' :
    [hostName, allowanceLabel ?? (quota.loading ? '正在读取套餐额度…' : '暂无套餐百分比，点击查看用量')].join(' · ')

  return <>
    <button type="button" className="rail-button host-quota-button" ref={trigger} data-testid="host-quota-button"
      aria-label={allowanceLabel ? `当前电脑用量，${allowanceLabel}` : '当前电脑用量'} disabled={hostName === undefined}
      title={title} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={async () => {
        if (open) { setOpen(false); return }
        if (beforeOpen && !await beforeOpen()) return
        setOpen(true)
      }}>
      {percent === undefined ? <IconGauge /> : <svg className="host-quota-ring" viewBox="0 0 36 36" role="progressbar"
        aria-label="Codex 套餐剩余额度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={allowanceLabel}>
        <circle className="host-quota-track" cx="18" cy="18" r="16" />
        {percent > 0 && <circle cx="18" cy="18" r="16" pathLength="100" strokeDasharray={`${percent} 100`} transform="rotate(-90 18 18)" />}
        <text x="18" y="18" dy=".35em" textAnchor="middle"
          textLength={percentLabel.length > 3 ? 24 : undefined} lengthAdjust="spacingAndGlyphs">{percentLabel}</text>
      </svg>}
    </button>
    {open && hostName !== undefined && createPortal(
      <div className="menu-panel rail-menu-panel host-quota-popover" id={panelId} ref={panel} tabIndex={-1}
        role="dialog" aria-label={`当前电脑用量 · ${hostName}`} data-testid="host-quota-popover"
        data-compact={quota.result?.status !== 'available' || undefined}>
        <HostAccountQuota client={client} provider={provider} onProviderChange={setProvider} hostName={hostName} codexQuota={quota} />
      </div>, document.body)}
  </>
}
