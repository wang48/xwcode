import { useEffect, useState } from 'react'
import type { AccountQuota, RemoteClient } from '../lib/types'
import { IconRefresh, IconX } from './icons'

const resetTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
})

function windowDuration(minutes?: number): string | undefined {
  if (!minutes || minutes <= 0) return undefined
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`
  if (minutes % 60 === 0) return `${minutes / 60} 小时`
  return `${minutes} 分钟`
}

export function AccountQuotaSection({ client, sessionId, name, onClose }: {
  client: RemoteClient
  sessionId: string
  name: string
  onClose: () => void
}) {
  const [result, setResult] = useState<AccountQuota | 'loading' | 'error'>('loading')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let current = true
    async function readQuota() {
      try {
        const value = await client.accountQuota?.(sessionId) ?? { status: 'unavailable', reason: 'unsupported-host' } as const
        if (current) setResult(value)
      } catch {
        if (current) setResult('error')
      }
    }
    void readQuota()
    return () => { current = false }
  }, [client, sessionId, revision])

  const unavailable = {
    authentication: `请在主机上检查 ${name} 的登录状态或 API 凭据。`,
    unsupported: `当前 ${name} 服务未提供账户额度查询。`,
    'unsupported-host': '当前主机版本未提供账户额度查询。',
    'not-reported': '服务商暂未返回账户额度。',
  }
  return (
    <section aria-label={`${name} 账户额度`} className="stats-account-quota" data-testid="account-quota">
      <div className="stats-detail-head">
        <span className="stats-detail-title">{name} 账户额度</span>
        <button type="button" className="icon-btn quota-refresh" aria-label="刷新账户额度" title="刷新账户额度"
          disabled={result === 'loading'} onClick={() => { setResult('loading'); setRevision(value => value + 1) }}>
          <IconRefresh size={14} />
        </button>
        <button type="button" className="icon-btn stats-detail-close" data-testid="stats-detail-close"
          aria-label="关闭用量明细" title="关闭" onClick={onClose}><IconX size={14} /></button>
      </div>
      <div className="stats-detail-rows" aria-live="polite" aria-busy={result === 'loading'}>
        {result === 'loading' ? '正在读取额度…' : result === 'error' ? '未能读取额度，请重试。'
          : result.status === 'unavailable' ? unavailable[result.reason] : <>
            {result.windows.map((window, index) => (
              <div key={index}>
                <div className="stats-detail-row">
                  <span>{[window.label, windowDuration(window.windowMinutes)].filter(Boolean).join(' · ')}</span>
                  <span className="stats-detail-value">剩余 {window.remainingPercent}%</span>
                </div>
                {window.resetsAt !== undefined && (
                  <div className="stats-quota-reset">重置于 {resetTime.format(window.resetsAt)}</div>
                )}
              </div>
            ))}
            {result.balances.map((balance, index) => (
              <div className="stats-detail-row" key={index}>
                <span>{balance.label}</span>
                <span className="stats-detail-value">{[balance.value, balance.unit].filter(Boolean).join(' ')}</span>
              </div>
            ))}
          </>}
      </div>
    </section>
  )
}
