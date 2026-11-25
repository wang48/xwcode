import { useEffect, useState } from 'react'
import type { CodexObservedState } from '@dsh-remote/client-core'
import type { CodexWriteControl, CodexWriteControlResult } from '../lib/types'
import { errorMessage } from './errors'
import { IconLock } from './icons'

interface Props {
  visible: boolean
  control?: CodexWriteControl
  observed?: CodexObservedState
  connected: boolean
  disabled: boolean
  busy: boolean
  setBusy: (busy: boolean) => void
  hasDraft: boolean
  onControl?: (action: 'acquire' | 'release', expectedTurnId?: string) => Promise<CodexWriteControlResult>
  onFork?: () => Promise<void>
  showToast: (kind: 'success' | 'error', text: string) => void
}

export function SessionWriteNotice({ visible, control, observed, connected, disabled, busy, setBusy, hasDraft, onControl, onFork, showToast }: Props) {
  const [confirmTurn, setConfirmTurn] = useState<string>()
  const [feedback, setFeedback] = useState<CodexWriteControlResult>()
  const canRelease = Boolean(onControl && control?.canRelease)
  const activeTurn = canRelease ? control?.turnId : undefined
  const confirming = activeTurn !== undefined && confirmTurn === activeTurn
  const stopping = feedback?.status === 'stopping' && observed !== 'idle' && (!activeTurn || feedback.turnId === activeTurn)
  const working = observed === 'active' || observed === 'waitingApproval' || observed === 'waitingInput'
  useEffect(() => {
    if (!connected || (!visible && !stopping)) {
      setConfirmTurn(undefined)
      setFeedback(undefined)
    } else if (observed === 'idle' || (activeTurn && activeTurn !== feedback?.turnId)) {
      setFeedback(previous => previous?.status === 'stopping' ? undefined : previous)
    }
  }, [connected, visible, stopping, observed, activeTurn, feedback?.turnId])
  if (!visible && !stopping) return null

  let title = working ? '本轮正在进行' : '会话输入权'
  let description = onControl ? '可以在这里接回输入，继续同一段对话。' : '请在占用会话的窗口释放后重试。'
  if (observed === 'waitingApproval') title = '本轮正在等待批准'
  if (observed === 'waitingInput') title = '本轮正在等待输入'
  if (canRelease) {
    title = activeTurn ? '本设备可以交还本轮输入权' : '本设备持有输入权'
    description = activeTurn ? '本轮结束后自动交还，也可以提前停止。' : '交还后，其他窗口可继续此会话。'
  } else if (feedback?.status === 'external') {
    title = '另一个 Codex 客户端持有输入权'
    description = '在那个客户端关闭此会话后，再点「接回输入」。'
  } else if (feedback?.status === 'unsupported') {
    description = '当前主机版本未提供手动交接。请更新 Remote 主机，或在占用窗口释放后重试发送。'
  } else if (working || feedback?.status === 'busy') {
    description = '本轮结束后可继续发送。如需提前交还，请在发起本轮的设备上操作。'
  }
  if (stopping) {
    title = '正在停止本轮'
    description = '停止完成后会自动交还输入权。'
  } else if (confirming) {
    title = '停止本轮并交还输入权？'
    description = '已产生的回复和当前草稿都会保留。'
  }
  if (!connected) description = '连接已断开，草稿保留在这里。'

  async function handleControl() {
    if (!onControl || disabled || stopping) return
    if (activeTurn && !confirming) {
      setConfirmTurn(activeTurn)
      return
    }
    setBusy(true)
    setConfirmTurn(undefined)
    try {
      const result = await onControl(canRelease ? 'release' : 'acquire', activeTurn)
      setFeedback(result.status === 'stopping' ? { ...result, turnId: activeTurn } : result)
      if (result.status === 'ready') showToast('success', '可以在这里发送，草稿已保留。')
      if (result.status === 'released') showToast('success', '已交还输入权，可在其他窗口继续。')
    } catch (cause) {
      showToast('error', errorMessage(cause, '暂时无法交接输入权，请重试。'))
    } finally {
      setBusy(false)
    }
  }

  async function fork() {
    if (!onFork || disabled) return
    setBusy(true)
    try { await onFork() }
    catch (cause) { showToast('error', errorMessage(cause, '创建分支失败')) }
    finally { setBusy(false) }
  }

  const label = stopping ? '正在交还…' : confirming ? '停止并交还' : canRelease ? '交还输入权' : '接回输入'
  return (
    <div className="composer-writer-notice" data-testid="writer-notice">
      <IconLock size={16} />
      <div role="status" className="writer-notice-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <div className="writer-notice-actions">
        {onControl && <button type="button" className="write-control-action" data-testid="write-control-action"
          disabled={disabled || stopping} onClick={() => void handleControl()}>{busy ? '请稍候…' : label}</button>}
        {confirming && <button type="button" className="link-btn" disabled={disabled} onClick={() => setConfirmTurn(undefined)}>取消</button>}
        {!confirming && onFork && <button type="button" className="link-btn fork-session" disabled={disabled}
          title="保留历史和当前草稿，在分支中继续" onClick={() => void fork()}>
          <span>{hasDraft ? '带草稿创建分支' : '创建分支'}</span>
        </button>}
      </div>
    </div>
  )
}
