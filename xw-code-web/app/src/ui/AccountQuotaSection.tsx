import type { RemoteClient } from '../lib/types'
import { IconRefresh } from './icons'
import { useAccountQuota } from './useAccountQuota'

const resetTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
})

export function quotaWindowDuration(minutes?: number): string | undefined {
  if (!minutes || minutes <= 0) return undefined
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`
  if (minutes % 60 === 0) return `${minutes / 60} 小时`
  return `${minutes} 分钟`
}

export type QuotaProvider = 'Codex' | 'DSH'

type QuotaRead = ReturnType<typeof useAccountQuota>

export function HostAccountQuota({ client, provider: name, onProviderChange, heading = '账户额度', codexQuota }: {
  client: RemoteClient
  provider: QuotaProvider
  onProviderChange: (provider: QuotaProvider) => void
  heading?: string
  codexQuota?: QuotaRead
}) {
  const sharedQuota = name === 'Codex' ? codexQuota : undefined
  const backend = name === 'Codex' ? 'codex' : 'harness'
  const ownQuota = useAccountQuota(client, sharedQuota ? undefined : backend)
  const { result, loading, failed, readQuota } = sharedQuota ?? ownQuota
  const unavailable = {
    authentication: name === 'DSH' ? '请在主机的 DSH 登录 DeepSeek 账户或配置官方 API Key。' : '请在主机上检查 Codex 的登录状态。',
    'custom-provider': '此主机使用自定义 API 地址，请到对应服务商查看余额和套餐。',
    'key-rejected': 'DeepSeek 拒绝了此 API Key。请检查主机 DSH 中的密钥后重试。',
    unsupported: `当前 ${name} 服务未提供账户额度查询。`,
    'unsupported-host': '当前主机版本未提供账户额度查询。',
    'not-reported': '服务商暂未返回账户额度。',
  }
  return (
    <section aria-label={`${name} 账户额度`} className="stats-account-quota host-quota-details" data-testid="account-quota">
      <div className="stats-detail-head host-quota-heading">
        <h3 title={heading}>{heading}</h3>
        <button type="button" className="icon-btn quota-refresh" aria-label="刷新账户额度" title="刷新账户额度"
          disabled={loading} onClick={() => void readQuota(true)}>
          <IconRefresh size={14} />
        </button>
      </div>
      <div className="host-source-picker" role="group" aria-label="选择额度账户">
        {(['Codex', 'DSH'] as const).map(option => <button type="button" key={option}
          data-testid={option === 'Codex' ? 'choose-codex' : 'choose-harness'} aria-pressed={option === name}
          onClick={() => onProviderChange(option)}>{option}</button>)}
      </div>
      <div key={name} className="stats-detail-rows" aria-live="polite" aria-busy={loading}>
        {failed && <p>{result ? '刷新失败，显示上次查询的额度。' : '未能读取额度，请重试。'}</p>}
        {!result ? loading && '正在读取额度…' : result.status === 'unavailable' ? unavailable[result.reason] : <>
            {result.walletSource && <div className="stats-detail-row"><span>钱包来源</span><span>{result.walletSource === 'deepseek-api' ? '主机的 DeepSeek API Key' : '主机的 DSH 登录账户'}</span></div>}
            {result.plan && <div className="stats-detail-row"><span>套餐</span><span className="stats-detail-value">{result.plan}</span></div>}
            {!result.windows.length && !result.balances.length && <p>服务商未返回可用额度。</p>}
            {result.windows.map((window, index) => (
              <div key={index}>
                <div className="stats-detail-row">
                  <span>{[window.label, quotaWindowDuration(window.windowMinutes)].filter(Boolean).join(' · ')}</span>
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
