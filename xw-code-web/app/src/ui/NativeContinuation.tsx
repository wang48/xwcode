import { useEffect, useState } from 'react'
import { splitAgentSessionId } from '../lib/session-id.js'
import type { RemoteHostInfo } from '../lib/types.js'
import { ClaudeDesktopBadge } from './backend.js'
import type { ClaudeReleaseResult } from './claude-continuation.js'

interface Props {
  host: RemoteHostInfo
  sessionId: string
  claudeDesktop?: boolean
  cwd?: string
  busy: boolean
  pending: boolean
  onRelease?: (nativeId: string, cwd: string, launch: boolean) => Promise<ClaudeReleaseResult>
}

export function NativeContinuation({ host, sessionId, claudeDesktop, cwd, busy, pending, onRelease }: Props) {
  const { backend, nativeId } = splitAgentSessionId(sessionId)
  const claude = backend === 'claude'
  const mapped = claude && claudeDesktop === true
  const desktop = claude && !mapped && window.desktopHandoff
  const [status, setStatus] = useState<{ available: boolean; reason?: string }>()
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!desktop) return
    let request = 0
    function check() {
      if (!desktop || document.hidden) return
      const token = ++request
      setStatus(undefined)
      void desktop.claudeStatus(host.deviceId).then(value => { if (token === request) setStatus(value) }, () => {
        if (token === request) setStatus({ available: false, reason: '暂时无法检查本机 Claude 桌面端。' })
      })
    }
    check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      request++
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [desktop, host.deviceId])
  useEffect(() => { if (busy) setResult('') }, [busy])
  const original = claude ? 'Claude Code' : backend === 'codex' ? 'Codex' : 'DeepSeek Harness'
  const verifiedFormat = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(nativeId)
  const launch = !!desktop && status?.available === true
  return <div className="session-continuation" data-testid="native-continuation">
    {mapped ? <><ClaudeDesktopBadge /> {host.name} · Claude Code</> :
      <>在「{host.name}」的 {original} 中继续，请核对原项目和会话 ID。</>}
    <code>{nativeId}</code>
    {busy ? '正在处理消息或等待审批，请结束后再切换。' : claude ?
      !cwd || !verifiedFormat ? '无法确认本机 Code 会话，请在原电脑手动核对。' :
      mapped ? `${onRelease ? '交还后，' : ''}回到原来的 Code 标签页。` :
      status?.reason || '仅支持本机 Code 会话。切换前请先交还输入。' : backend === 'codex' ?
      '若另一窗口持有输入权，请先在该窗口交还。' : '独立窗口未显示新消息时，请等任务结束后重启 DeepSeek Harness。'}
    {claude && onRelease && verifiedFormat && cwd && <div><button type="button" disabled={busy || pending || (!!desktop && !status)}
      onClick={async () => {
        setResult('')
        const outcome = await onRelease(nativeId, cwd, launch)
        if (outcome) setResult(outcome === 'launched' ? '已请求打开，请在 Claude 中核对原会话。' : '已交还输入，可在原电脑继续。')
      }}>{pending ? '正在交还…' : launch ? '在 Claude 桌面端继续' : '交还 Claude 输入'}</button></div>}
    {result && <div role="status">{result}</div>}
  </div>
}
