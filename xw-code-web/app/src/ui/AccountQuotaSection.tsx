import { useEffect, useMemo, useState, type ReactNode } from 'react'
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

export function AccountQuotaSection({ client, sessionId, name, onClose, providerPicker }: {
  client: RemoteClient
  sessionId?: string
  name: 'Codex' | 'DSH'
  onClose?: () => void
  providerPicker?: ReactNode
}) {
  const [revision, setRevision] = useState(0)
  const request = useMemo(() => ({ client, name, sessionId, revision }), [client, name, sessionId, revision])
  const [response, setResponse] = useState<{ request: typeof request; value: AccountQuota | 'error' }>()
  const result = response?.request === request ? response.value : 'loading'
  useEffect(() => {
    let current = true
    async function readQuota() {
      const { client, name, sessionId } = request
      try {
        const query = sessionId ? client.accountQuota?.(sessionId) : client.backendAccountQuota?.(name === 'Codex' ? 'codex' : 'harness')
        const value = await query ?? { status: 'unavailable', reason: 'unsupported-host' } as const
        if (current) setResponse({ request, value })
      } catch {
        if (current) setResponse({ request, value: 'error' })
      }
    }
    void readQuota()
    return () => { current = false }
  }, [request])

  const unavailable = {
    authentication: name === 'DSH' ? '请在主机的 DSH 登录 DeepSeek 账户或配置官方 API Key。' : '请在主机上检查 Codex 的登录状态。',
    'custom-provider': '此主机使用自定义 API 地址，请到对应服务商查看余额和套餐。',
    'key-rejected': 'DeepSeek 拒绝了此 API Key。请检查主机 DSH 中的密钥后重试。',
    unsupported: `当前 ${name} 服务未提供账户额度查询。`,
    'unsupported-host': '当前主机版本未提供账户额度查询。',
    'not-reported': '服务商暂未返回账户额度。',
  }
  return (
    <section aria-label={`${name} 账户额度`} className="stats-account-quota" data-testid="account-quota">
      <div className={providerPicker ? 'stats-detail-head host-quota-heading' : 'stats-detail-head'}>
        {providerPicker ? <h3>账户额度</h3> : <span className="stats-detail-title">{name} 账户额度</span>}
        <button type="button" className="icon-btn quota-refresh" aria-label="刷新账户额度" title="刷新账户额度"
          disabled={result === 'loading'} onClick={() => setRevision(value => value + 1)}>
          <IconRefresh size={14} />
        </button>
        {!providerPicker && onClose && <button type="button" className="icon-btn stats-detail-close" data-testid="stats-detail-close"
          aria-label="关闭用量明细" title="关闭" onClick={onClose}><IconX size={14} /></button>}
      </div>
      {providerPicker}
      <div className="stats-detail-rows" aria-live="polite" aria-busy={result === 'loading'}>
        {result === 'loading' ? '正在读取额度…' : result === 'error' ? '未能读取额度，请重试。'
          : result.status === 'unavailable' ? unavailable[result.reason] : <>
            {result.walletSource && <div className="stats-detail-row"><span>钱包来源</span><span>{result.walletSource === 'deepseek-api' ? '主机的 DeepSeek API Key' : '主机的 DSH 登录账户'}</span></div>}
            {result.plan && <div className="stats-detail-row"><span>套餐</span><span className="stats-detail-value">{result.plan}</span></div>}
            {!result.windows.length && !result.balances.length && <p>服务商未返回可用额度。</p>}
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
            {name === 'DSH' && !result.windows.length && <p className="stats-quota-reset">此钱包未提供周期套餐余量。其他服务商的用量请在相应账户查看。</p>}
          </>}
      </div>
    </section>
  )
}
