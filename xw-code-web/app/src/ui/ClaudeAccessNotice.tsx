import { useState } from 'react'
import type { ClaudeMode } from '../lib/host-runtime-capabilities.js'
import { useLocalClaudeSetup } from './ClaudeDesktopSetup'
import { IconAlertCircle, IconLock, IconSettings } from './icons'
import './agent-availability.css'

export interface ClaudeAccess {
  hostId: string
  mode: ClaudeMode
  reason?: string
}

function unavailableReason(reason: string | undefined, setup?: string) {
  if (setup === 'off') return '这台电脑尚未启用 Claude 桌面端。'
  if (reason === 'Not enabled on the Host.') return '这台电脑尚未启用 Claude。'
  if (reason === 'Enabled on the Host but not ready yet.') return '这台电脑已启用 Claude，服务尚未就绪。'
  return reason?.trim() || '暂时无法确认这台电脑上的 Claude 服务。'
}

export function ClaudeAccessNotice({ hostId, mode, reason, onSettingsOpened }: ClaudeAccess & {
  onSettingsOpened?: () => void
}) {
  const local = useLocalClaudeSetup(hostId)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const creating = !!onSettingsOpened
  const unavailable = mode === 'unavailable'
  const title = unavailable ? 'Claude 暂不可用' : creating ? '无法新建 Claude 会话' : 'Claude 会话只读'
  const description = unavailable
    ? unavailableReason(reason, local?.setup)
    : mode === 'desktop-text'
      ? creating ? '只能在已有的桌面端 Code 会话中发送文字。新建需要 ACP 适配器。'
        : '文字续聊仅限已核实的桌面端 Code 会话，当前会话不符合条件。'
      : mode === 'desktop-read-only'
        ? creating ? '桌面端当前仅可查看。新建需要 ACP 适配器。' : '桌面端当前仅可查看，文字续聊未启用或暂不可用。'
        : '这台电脑未提供 Claude 输入。请检查 Claude Code CLI 和 ACP 适配器。'
  const canUseText = !creating && mode === 'desktop-read-only'

  async function openSettings() {
    if (!local || opening) return
    setFailed(false)
    setOpening(true)
    try {
      if (await local.open()) onSettingsOpened?.()
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }

  return <section className="agent-availability claude-access"
    data-testid={creating ? 'claude-create-notice' : 'agent-readonly-notice'}>
    <div className="availability-copy" role="status">
      <strong>{unavailable ? <IconAlertCircle size={17} /> : <IconLock size={16} />}{title}</strong>
      <span>{description}</span>
    </div>
    {local && <button type="button" onClick={() => void openSettings()} disabled={opening} data-testid="claude-settings">
      <IconSettings size={16} />{opening ? '正在打开…' : '打开「我的电脑」设置'}
    </button>}
    {failed && <div role="alert">无法打开设置。请在原电脑上检查，或稍后重试。</div>}
    <details>
      <summary>{!local && '在原电脑'}{canUseText ? '设置文字续聊' : unavailable ? '检查 Claude 设置' : '设置 ACP 适配器'}</summary>
      <ol>
        <li>在原电脑打开 XW Code「设置 → 我的电脑」，查看「Claude 桌面端」的状态和权限。</li>
        {canUseText
          ? <>
            <li>等任务结束后，点「启用文字续聊」并核对授权范围。仅能在原 Code 会话中发送文字，不能切换模型或使用工具。</li>
            <li>没有此按钮或提示 CLI 不兼容时，请确认 Claude Code CLI 已登录，必要时更新，再完全退出并重启 XW Code。</li>
          </>
          : <li>要{creating ? '新建会话' : '使用完整输入功能'}，请在原电脑登录 Claude Code CLI，安装 ACP 适配器后重启 XW Code 并检查工具权限。
            <code>npm install -g @agentclientprotocol/claude-agent-acp</code>
          </li>}
      </ol>
    </details>
  </section>
}
