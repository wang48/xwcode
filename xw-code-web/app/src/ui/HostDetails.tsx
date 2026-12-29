import { useEffect, useState, type ReactNode } from 'react'
import type { HostConnectionDetails, HostRuntimeCapabilities, RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { HostAccountQuota, type QuotaProvider } from './AccountQuotaSection'
import { BACKEND_META, BACKEND_ORDER } from './backend'
import { ClaudeDesktopSetup } from './ClaudeDesktopSetup'
import type { HostPreferences } from './host-preferences'
import type { CatalogSnapshot } from './session-groups'
import { IconChevronLeft, IconSettings } from './icons'

const pathLabels = {
  LAN: 'LAN 直连', P2P: 'P2P 直连', TURN: 'TURN 中继', Relay: 'Relay 中继', WebRTC: 'WebRTC',
}

function traffic(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

/** Only sample while the picker is open, on this exact Host channel. */
export function HostTransport({ client, hostId, compact }: { client: RemoteClient; hostId: string; compact?: boolean }) {
  const [details, setDetails] = useState<HostConnectionDetails>()
  useEffect(() => {
    if (!client.connectionDetails) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const sample = async () => {
      const value = await client.connectionDetails?.().catch(() => undefined)
      if (!active) return
      setDetails(value)
      timer = setTimeout(sample, 5000)
    }
    void sample()
    return () => { active = false; clearTimeout(timer) }
  }, [client, hostId])
  if (!details || details.hostDeviceId !== hostId) return null
  const { mode, bytesSent, bytesReceived, rttMs } = details
  if (compact) return <span data-testid="host-transport" data-mode={mode}> · {mode === 'LAN' || mode === 'P2P' ? '直连' : mode === 'WebRTC' ? 'WebRTC' : '中继'}</span>
  return <p className="host-version" data-testid="host-transport-details" data-mode={mode}
    data-bytes-sent={bytesSent} data-bytes-received={bytesReceived}>
    数据通道：{pathLabels[mode]}{rttMs !== undefined && ` · 往返 ${rttMs} ms`}
    <br />已发送 {traffic(bytesSent)} · 已接收 {traffic(bytesReceived)}
  </p>
}

const capabilityNames = [
  ['codexSubmit', 'Codex 多端发送'], ['codexNativeQueue', '原窗口排队'],
  ['codexQuota', 'Codex 额度查询'], ['dshQuota', 'DSH 钱包查询'],
  ['codexQueueManagement', '排队消息管理'],
] as const

function HostInfo({ host, connected, capabilities, onDismiss }: {
  host: RemoteHostInfo; connected: boolean; capabilities?: HostRuntimeCapabilities; onDismiss: () => void
}) {
  const hostId = host.deviceId
  const [pendingHost, setPendingHost] = useState<string>()
  const [settingsError, setSettingsError] = useState(false)
  useEffect(() => {
    if (!connected) return
    let current = true
    void window.desktopShell?.getHostStatus?.().then(status => {
      if (current) setPendingHost(status.updatePending ? status.hostDeviceId : undefined)
    }).catch(() => {})
    return () => { current = false }
  }, [hostId, connected])

  const versions = [host.harnessVersion && `Harness ${host.harnessVersion}`, host.clientVersion && `客户端 ${host.clientVersion}`].filter(Boolean)
  const support = connected && capabilities?.hostDeviceId === hostId ? capabilities : undefined
  const missing = capabilityNames.filter(([key]) => support?.[key] === 'unsupported').map(([, name]) => name)
  const unknown = capabilityNames.filter(([key]) => support?.[key] === 'unknown').map(([, name]) => name)
  const pending = connected && pendingHost === hostId
  return <>
    {pending && <div className="host-capabilities" data-testid="host-update" role="status">
      <strong>会话服务更新待重启</strong>
      <span>请等任务结束后再重启。</span>
      {window.desktopSettings && <button type="button" className="link-btn" onClick={async () => {
        try {
          await window.desktopSettings!.open('tools')
          onDismiss()
        } catch { setSettingsError(true) }
      }}>打开应用与维护</button>}
      {settingsError && <span>打开失败，请从桌面设置进入「应用与维护」。</span>}
    </div>}
    {(versions.length > 0 || support) && <details className="host-info">
      <summary>{support ? '版本与功能' : '版本信息'}</summary>
      {versions.length > 0 && <p className="host-version">{versions.join(' · ')}</p>}
      {support && <div className="host-capabilities" data-testid="host-capabilities">
        {unknown.length === capabilityNames.length ? '这台电脑未报告支持的功能。' :
          missing.length || unknown.length ? <>
            {missing.length > 0 && <span>不支持 {missing.join('、')}</span>}
            {unknown.length > 0 && <span>暂时无法确认 {unknown.join('、')}</span>}
          </> : '支持多端发送、原窗口排队、排队消息管理和账户额度查询。'}
      </div>}
    </details>}
  </>
}

interface HostDetailsProps {
  host: RemoteHostInfo
  platform: string
  deviceLabel: string
  preferences: HostPreferences
  catalog?: CatalogSnapshot
  client?: RemoteClient
  capabilities?: HostRuntimeCapabilities
  settingsOpen: boolean
  connecting: boolean
  switchingHost: boolean
  canConnect: boolean
  checking: boolean
  onRefresh: () => void
  error: ReactNode
  onDisconnect?: () => void
  onConnect: () => void
  onSettings: () => void
  onBack: () => void
  onSave: (id: string, preferences: HostPreferences) => void
  onDismiss: () => void
}

export function HostDetails({ host, platform, deviceLabel, preferences, catalog, client, capabilities, settingsOpen,
  connecting, switchingHost, canConnect, checking, onRefresh, error, onDisconnect, onConnect, onSettings, onBack, onSave, onDismiss }: HostDetailsProps) {
  const [provider, setProvider] = useState<QuotaProvider>()
  const [manageError, setManageError] = useState('')
  const name = preferences.alias || host.name
  return <section className="host-detail-view" data-testid="host-details" data-host-id={host.deviceId}>
    <header className="host-detail-header">
      <button type="button" className="icon-btn" data-testid="host-details-back"
        aria-label={settingsOpen ? '返回电脑详情' : '返回电脑列表'} onClick={onBack}><IconChevronLeft size={18}/></button>
      <div className="host-detail-identity">
        <strong id="picker-title" title={settingsOpen ? undefined : name}>{settingsOpen ? '电脑设置' : name}</strong>
        <small title={host.deviceId}>{settingsOpen ? name + ' · ' : ''}{platform} · {deviceLabel}</small>
      </div>
      {!settingsOpen && <button type="button" className="host-detail-settings" data-testid="host-details-settings"
        title="电脑设置、账户额度和连接详情" onClick={onSettings}><IconSettings size={16}/>设置</button>}
    </header>
    <div className="host-detail-body" key={settingsOpen ? 'settings' : 'overview'}
      data-testid={settingsOpen ? 'host-settings-page' : 'host-overview'}>
      {error}
      {!client && <div className="host-quota-unavailable">
        {(connecting || !error) && <p role="status">{connecting ? '正在连接电脑…' : checking ? '正在检查电脑状态…'
          : window.desktopLocalHost ? '本机会话服务未连接，请重试。' : onDisconnect ? '连接已中断。请检查这台电脑的网络，并保持 XW Code 运行。'
          : canConnect ? '连接后就能查看这台电脑的会话和账户额度。' : '这台电脑已离线。请唤醒电脑，检查网络，并打开 XW Code。'}</p>}
        {canConnect ? <button type="button" className="btn-primary" data-testid="host-details-connect"
          disabled={connecting || switchingHost} onClick={onConnect}>{onDisconnect ? '重新连接' : '连接这台电脑'}</button>
          : <button type="button" className="btn-primary" data-testid="host-details-refresh"
            disabled={checking || switchingHost} onClick={onRefresh}>{checking ? '正在检查…' : '重新检查'}</button>}
      </div>}
      {settingsOpen ? <>
        {client && !switchingHost && <ClaudeDesktopSetup hostId={host.deviceId} inDetails capabilities={capabilities} onError={setManageError} />}
        {manageError && <div className="banner-error" role="alert">{manageError}</div>}
        <HostPreferencesForm host={host} preferences={preferences} catalog={catalog} onSave={onSave} onBack={onBack} />
        {client && <HostAccountQuota client={client} provider={provider} onProviderChange={setProvider} />}
        {client && <HostTransport client={client} hostId={host.deviceId} />}
        <HostInfo key={host.deviceId} host={host} connected={!!client} capabilities={capabilities} onDismiss={onDismiss} />
      </> : <>
        {client && <div className="host-overview-status">
          <span>连接状态</span>
          <span className="connection-indicator" data-state="connected" role="status">
            <span className="state-dot" aria-hidden="true" />
            <span>已连接{window.desktopLocalHost ? ' · 本机直连' : <HostTransport compact client={client} hostId={host.deviceId} />}</span>
          </span>
        </div>}
        {onDisconnect && <button type="button" className="btn-ghost host-disconnect" disabled={switchingHost}
          data-testid="host-details-disconnect" onClick={onDisconnect}>断开这台电脑</button>}
      </>}
    </div>
  </section>
}

function HostPreferencesForm({ host, preferences, catalog, onSave, onBack }:
  Pick<HostDetailsProps, 'host' | 'preferences' | 'catalog' | 'onSave' | 'onBack'>) {
  const [draft, setDraft] = useState(preferences)
  const [saveError, setSaveError] = useState('')
  return <form className="host-preferences" onSubmit={event => {
    event.preventDefault()
    try {
      onSave(host.deviceId, { ...draft, alias: draft.alias.trim() })
      onBack()
    } catch { setSaveError('保存失败，请检查浏览器是否允许本地存储。') }
  }}>
    <label>电脑显示名称<input maxLength={80} value={draft.alias} placeholder={host.name}
      onChange={event => setDraft({...draft, alias:event.target.value})}/></label>
    <fieldset><legend>在侧栏显示</legend>
      {BACKEND_ORDER.filter(source => ['harness','codex','claude'].includes(source) ||
        draft.sources.includes(source) || catalog?.sessions.some(item => item.backend === source)
      ).map(source => <label key={source}><input type="checkbox" data-source={source}
        checked={draft.sources.includes(source)} disabled={source === 'harness'}
        onChange={event => setDraft({...draft, sources:event.target.checked ? [...draft.sources, source] : draft.sources.filter(item => item !== source)})}/>
        {BACKEND_META[source].label}</label>)}
    </fieldset>
    {saveError && <span role="alert">{saveError}</span>}
    <div className="host-preference-actions"><button type="button" className="btn-ghost" onClick={onBack}>取消</button>
      <button type="submit" className="btn-primary">保存</button></div>
  </form>
}
