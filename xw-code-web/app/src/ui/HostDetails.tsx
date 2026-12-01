import { useEffect, useState, type ReactNode } from 'react'
import type { HostRuntimeCapabilities, RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { AccountQuotaSection } from './AccountQuotaSection'
import { BACKEND_META, BACKEND_ORDER } from './backend'
import type { HostPreferences } from './host-preferences'
import type { CatalogSnapshot } from './session-groups'
import { IconChevronLeft, IconSettings } from './icons'

const capabilityNames = [
  ['codexSubmit', 'Codex 多端发送'], ['codexNativeQueue', '原窗口排队'],
  ['codexQuota', 'Codex 额度查询'], ['dshQuota', 'DSH 钱包查询'],
  ['codexQueueManagement', '排队消息管理'],
] as const

function HostCapabilities({ hostId, capabilities, onDismiss }: {
  hostId: string; capabilities?: HostRuntimeCapabilities; onDismiss: () => void
}) {
  const [updatePending, setUpdatePending] = useState(false)
  const [settingsError, setSettingsError] = useState(false)
  useEffect(() => {
    let current = true
    void window.desktopShell?.getHostStatus?.().then(status => {
      if (current) setUpdatePending(status.hostDeviceId === hostId && status.updatePending === true)
    }).catch(() => {})
    return () => { current = false }
  }, [hostId])

  if (updatePending) return <div className="host-capabilities" data-testid="host-capabilities" role="status">
    <strong>本机会话服务有更新待重启</strong>
    <span>任务结束后，在「应用与维护」点「重启会话服务」。</span>
    {window.desktopSettings && <button type="button" className="link-btn" onClick={async () => {
      try {
        await window.desktopSettings!.open('tools')
        onDismiss()
      } catch { setSettingsError(true) }
    }}>打开维护设置</button>}
    {settingsError && <span>未能打开设置，请从桌面设置进入「应用与维护」。</span>}
  </div>

  if (!capabilities || capabilities.hostDeviceId !== hostId) return null
  const missing = capabilityNames.filter(([key]) => capabilities[key] === 'unsupported').map(([, name]) => name)
  const unknown = capabilityNames.filter(([key]) => capabilities[key] === 'unknown').map(([, name]) => name)
  const legacy = unknown.length === capabilityNames.length
  return <div className="host-capabilities" data-testid="host-capabilities">
    {legacy ? '主机未声明功能。如遇占用，请核对桌面服务地址。已更新 Host 的设备可在任务结束后重启会话服务。' :
      missing.length || unknown.length ? <>
        {missing.length > 0 && <span>当前主机未提供 {missing.join('、')}。</span>}
        {unknown.length > 0 && <span>主机未声明是否支持{unknown.join('、')}。</span>}
      </> : '支持多端发送、原窗口排队、排队消息管理和账户额度查询。'}
  </div>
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
  error: ReactNode
  onConnect: () => void
  onSettings: () => void
  onBack: () => void
  onSave: (id: string, preferences: HostPreferences) => void
  onDismiss: () => void
}

export function HostDetails({ host, platform, deviceLabel, preferences, catalog, client, capabilities, settingsOpen,
  connecting, switchingHost, canConnect, error, onConnect, onSettings, onBack, onSave, onDismiss }: HostDetailsProps) {
  const [provider, setProvider] = useState<'Codex' | 'DSH'>('Codex')
  const name = preferences.alias || host.name
  return <section className="host-detail-view" data-testid="host-details" data-host-id={host.deviceId}>
    <header className="host-detail-header">
      <button type="button" className="icon-btn" data-testid="host-details-back"
        aria-label={settingsOpen ? '返回主机详情' : '返回主机列表'} onClick={onBack}><IconChevronLeft size={18}/></button>
      <div className="host-detail-identity">
        <strong id="picker-title" title={settingsOpen ? undefined : name}>{settingsOpen ? '主机设置' : name}</strong>
        <small title={host.deviceId}>{settingsOpen ? name + ' · ' : ''}{platform} · {deviceLabel}</small>
      </div>
      {!settingsOpen && <button type="button" className="host-detail-settings" data-testid="host-details-settings"
        onClick={onSettings}><IconSettings size={16}/>设置</button>}
    </header>
    <div className="host-detail-body" key={settingsOpen ? 'settings' : 'overview'}>
      {error}
      {settingsOpen ? <>
        <HostPreferencesForm host={host} preferences={preferences} catalog={catalog} onSave={onSave} onBack={onBack} />
        {(host.harnessVersion || host.clientVersion) && <p className="host-version">{[
          host.harnessVersion && `Harness ${host.harnessVersion}`, host.clientVersion && `Client ${host.clientVersion}`,
        ].filter(Boolean).join(' · ')}</p>}
        {client && <HostCapabilities hostId={host.deviceId} capabilities={capabilities} onDismiss={onDismiss}/>}
      </> : client ? <div className="host-quota-details">
        <AccountQuotaSection client={client} name={provider} providerPicker={
          <div className="host-source-picker" role="group" aria-label="选择额度账户">
            {(['Codex', 'DSH'] as const).map(name => <button type="button" key={name}
              data-testid={name === 'Codex' ? 'choose-codex' : 'choose-harness'} aria-pressed={name === provider}
              onClick={() => setProvider(name)}>{name}</button>)}
          </div>
        } />
      </div> : <div className="host-quota-unavailable">
        <p role="status">{connecting ? '正在连接主机…' : canConnect ? '连接此主机后可查看账户额度。' : '主机离线，上线后可查看账户额度。'}</p>
        {canConnect && <button type="button" className="btn-primary" data-testid="host-details-connect"
          disabled={connecting || switchingHost} onClick={onConnect}>连接此主机</button>}
      </div>}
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
    <label>主机显示名称<input maxLength={80} value={draft.alias} placeholder={host.name}
      onChange={event => setDraft({...draft, alias:event.target.value})}/></label>
    <fieldset><legend>显示的会话</legend>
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
