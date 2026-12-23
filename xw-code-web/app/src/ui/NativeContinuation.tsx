import { useEffect, useState } from 'react'
import { splitAgentSessionId } from '../lib/session-id.js'
import type { RemoteHostInfo } from '../lib/types.js'

interface Props {
  host: RemoteHostInfo
  sessionId: string
  cwd?: string
  busy: boolean
  pending: boolean
  onRelease?: (nativeId: string, cwd: string, launch: boolean) => Promise<boolean>
}

export function NativeContinuation({ host, sessionId, cwd, busy, pending, onRelease }: Props) {
  const { backend, nativeId } = splitAgentSessionId(sessionId)
  const desktop = backend === 'claude' && window.desktopHandoff
  const [status, setStatus] = useState<{ available: boolean; reason?: string }>()
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!desktop) return
    let active = true
    void desktop.claudeStatus(host.deviceId).then(value => { if (active) setStatus(value) }, () => {
      if (active) setStatus({ available: false, reason: '暂时无法检查本机 Claude 桌面端。' })
    })
    return () => { active = false }
  }, [desktop, host.deviceId])
  const claude = backend === 'claude'
  const original = claude ? 'Claude Code' : backend === 'codex' ? 'Codex' : 'DeepSeek Harness'
  const verifiedFormat = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(nativeId)
  const launch = !!status?.available
  return <div className="session-continuation" data-testid="native-continuation">
    在「{host.name}」的 {original} 中继续，请核对原项目和会话 ID。
    <code>{nativeId}</code>
    {busy ? '正在处理消息或等待审批，请结束后再切换。' : claude ?
      !cwd || !verifiedFormat ? '无法确认本机 Code 会话，请在原电脑手动核对。' :
      status?.reason || '仅支持本机 Code 会话。切换前请先交还输入。' : backend === 'codex' ?
      '若另一窗口持有输入权，请先在该窗口交还。' : '独立窗口未显示新消息时，请等任务结束后重启 DeepSeek Harness。'}
    {claude && onRelease && verifiedFormat && cwd && <div><button type="button" disabled={busy || pending || (!!desktop && !status)}
      onClick={async () => {
        setResult('')
        if (await onRelease(nativeId, cwd, launch)) setResult(launch ? '已请求打开，请在 Claude 中核对原会话。' : '已交还输入，可在原电脑继续。')
      }}>{pending ? '正在交还…' : launch ? '在 Claude 桌面端继续' : '交还 Claude 输入'}</button></div>}
    {result && <div role="status">{result}</div>}
  </div>
}
