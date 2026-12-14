import { useEffect, useRef, useState } from 'react'
import type { CodexObservedState } from '@dsh-remote/client-core'
import type { CodexWriteControl, CodexWriteControlResult } from '../lib/types'
import { errorMessage } from './errors'
import { IconLock } from './icons'

interface Props {
  visible: boolean
  automaticInput?: boolean
  harnessWriterHeld?: 'waiting' | 'confirming' | 'stopped'
  continueHere?: (action: () => void) => void
  onHandoffHarness?: () => void
  control?: CodexWriteControl
  observed?: CodexObservedState
  connected: boolean
  disabled: boolean
  busy: boolean
  setBusy: (busy: boolean) => void
  hasDraft: boolean
  onQueue?: () => Promise<void>
  onControl?: (action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string, signal?: AbortSignal) => Promise<CodexWriteControlResult>
  onFork?: () => Promise<void>
  showToast: (kind: 'success' | 'error', text: string) => void
}

const waitLimitMs = 120_000

function waitForNextCheck(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, delay)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

export function SessionWriteNotice({ visible, automaticInput, harnessWriterHeld, continueHere, onHandoffHarness, control, observed, connected, disabled, busy, setBusy, hasDraft, onQueue, onControl, onFork, showToast }: Props) {
  const [confirmTurn, setConfirmTurn] = useState<string>()
  const [feedback, setFeedback] = useState<CodexWriteControlResult>()
  const [waitState, setWaitState] = useState<'checking' | 'waiting' | 'expired' | 'backgrounded'>()
  const acquire = useRef<AbortController | null>(null)
  const acquiring = waitState === 'checking' || waitState === 'waiting'
  const available = connected && !!onControl
  useEffect(() => {
    const cancel = () => acquire.current?.abort()
    const background = () => acquire.current?.abort('backgrounded')
    const hide = () => { if (document.hidden) background() }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', background)
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', background)
    }
  }, [available])
  const canRelease = Boolean(onControl && control?.canRelease)
  const canTakeOver = Boolean(onControl && control?.canTakeOver)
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
  if (!visible && !stopping && !acquiring) return null

  let title = automaticInput ? '会话输入权' : working ? '其他窗口处理中，结束后可发送' : '输入权在其他窗口'
  let description = ''
  if (observed === 'waitingApproval') title = '其他窗口等待批准'
  if (observed === 'waitingInput') title = '其他窗口等待输入'
  if (canRelease) {
    title = activeTurn ? (control?.canSteer ? '本设备控制本轮' : '本轮结束后自动交还') : '输入权在本设备'
  } else if (canTakeOver) {
    title = '其他设备持有输入权'
    description = automaticInput ? '发送时会自动接续。' : control?.turnId ? '接管后可在本轮追加指令。' : '接管后即可在这里发送。'
  } else if (onQueue || control?.canQueue) {
    title = '原生 Codex 持有输入权'
    description = '发送后由原窗口在同一会话继续处理。'
  } else if (feedback?.status === 'external') {
    title = '另一个 Codex 客户端持有输入权'
    description = '在原生 Codex 中关闭会话即可释放。只有手机时，可带草稿创建分支。'
  } else if (feedback?.status === 'unsupported') {
    description = '请在占用窗口释放输入权，或更新主机后重试。'
  } else if (feedback?.status === 'busy') {
    title = working ? '其他设备正在处理本轮' : '输入权在其他设备'
    description = working ? '等本轮结束，或在发起设备交还后再试。' : '在持有输入权的设备点「交还输入权」，或稍后再试。'
  } else if (harnessWriterHeld) {
    title = harnessWriterHeld === 'confirming' ? '正在确认原会话是否已接收消息'
      : harnessWriterHeld === 'waiting' ? '原 DSH 进程占用会话，30 秒内自动重试' : '已停止等待，草稿已保留'
    if (harnessWriterHeld !== 'confirming') {
      description = harnessWriterHeld === 'waiting' ? '等任务完成再完全退出独立 DSH，释放后自动发送。' : '等任务完成，完全退出独立 DSH 后重试。下次可从 XW Code 打开共享 DSH 窗口。'
      if (onFork) description += '分支保留到最近完成的一轮，需手动发送。'
    }
  } else if (!onControl && !working) {
    title = '等待其他窗口释放输入权'
  }
  if (waitState === 'checking') {
    title = '正在检查输入权'
    description = '请保持本页在前台。'
  } else if (waitState === 'waiting') {
    title = working ? '正在等待本轮结束并接回输入' : '正在等待接回输入'
    description = automaticInput && (control?.canQueue || feedback?.canQueue) ? '原窗口释放后会自动接回，也可以直接发送草稿。'
      : onQueue ? '原窗口释放后会自动接回。也可取消等待，把草稿发送到原窗口。' : feedback?.status === 'external'
      ? '原生 Codex 关闭此会话后会自动接回。只有手机时，可取消等待并创建分支。'
      : working ? '请等发起端结束本轮并交还输入权。' : '请在持有端交还输入权。'
    description += '请保持本页在前台，最多等待 2 分钟。'
  } else if (waitState === 'backgrounded' && !canRelease) {
    title = '切到后台后已取消等待'
    description = automaticInput ? '草稿已保留，可以直接发送。' : '草稿已保留，点「接回输入」可继续等待。'
  } else if (waitState === 'expired' && !canRelease) {
    title = '两分钟内未能接回输入'
    description = '草稿已保留。请在持有端关闭会话或交还输入权，再点接回。'
  }
  if (stopping) {
    title = '正在停止本轮并交还输入权'
    description = ''
  } else if (confirming) {
    title = '停止本轮并交还输入权？'
    description = '已产生的回复和当前草稿都会保留。'
  }
  if (!connected) description = '连接已断开，草稿保留在这里。'

  async function handleControl() {
    if (acquiring) { acquire.current?.abort(); return }
    if (!onControl || disabled || stopping) return
    if (activeTurn && !confirming) {
      setConfirmTurn(activeTurn)
      return
    }
    const attempt = canRelease || canTakeOver ? undefined : new AbortController()
    const blocksSend = !attempt || !automaticInput
    acquire.current = attempt ?? null
    const deadline = Date.now() + waitLimitMs
    const cancelled = () => {
      const reason = attempt?.signal.reason
      setWaitState(reason === 'expired' || reason === 'backgrounded' ? reason : undefined)
      if (blocksSend) setBusy(false)
    }
    attempt?.signal.addEventListener('abort', cancelled, { once: true })
    const expiry = attempt && window.setTimeout(() => attempt.abort('expired'), waitLimitMs)
    setWaitState(attempt ? 'checking' : undefined)
    if (blocksSend) setBusy(true)
    setConfirmTurn(undefined)
    try {
      let delay = 2000
      let result = await onControl(canTakeOver ? 'takeover' : canRelease ? 'release' : 'acquire', canTakeOver ? control?.turnId : activeTurn, attempt?.signal)
      while (attempt && !attempt.signal.aborted && !result.canRelease && !result.canTakeOver && (result.status === 'external' || result.status === 'busy')) {
        setFeedback(result)
        setWaitState('waiting')
        await waitForNextCheck(delay, attempt.signal)
        if (Date.now() >= deadline) attempt.abort('expired')
        if (document.hidden) attempt.abort('backgrounded')
        attempt.signal.throwIfAborted()
        result = await onControl('acquire', undefined, attempt.signal)
        delay = Math.min(10_000, delay * 2)
      }
      attempt?.signal.throwIfAborted()
      setWaitState(undefined)
      setFeedback(result.status === 'stopping' ? { ...result, turnId: activeTurn } : result)
      if (canTakeOver && result.canSteer) showToast('success', '已接管本轮，可以追加指令。')
      if (result.status === 'ready') showToast('success', '已接回输入，草稿已保留。')
      if (result.status === 'released') showToast('success', '已交还输入权，可在其他窗口继续。')
    } catch (cause) {
      if (!attempt?.signal.aborted) {
        setWaitState(undefined)
        showToast('error', errorMessage(cause, '暂时无法交接输入权，请重试。'))
      }
    } finally {
      window.clearTimeout(expiry)
      attempt?.signal.removeEventListener('abort', cancelled)
      if (!attempt || acquire.current === attempt) {
        acquire.current = null
        if (blocksSend && !attempt?.signal.aborted) setBusy(false)
      }
    }
  }

  async function fork() {
    if (!onFork || disabled) return
    setBusy(true)
    try { await onFork() }
    catch (cause) { showToast('error', errorMessage(cause, '创建分支失败')) }
    finally { setBusy(false) }
  }

  const label = stopping ? '正在交还…' : confirming ? '停止并交还' : canTakeOver ? '接管输入' : canRelease ? '交还输入权' : '接回输入'
  return (
    <div className="composer-writer-notice" data-testid="writer-notice" data-detailed={description ? true : undefined}>
      <IconLock size={16} />
      <div role="status" className="writer-notice-copy">
        <strong>{title}</strong>
        {description && <span>{description}</span>}
      </div>
      <div className="writer-notice-actions">
        {onHandoffHarness && continueHere && <div className="writer-handoff">
          <button type="button" className="write-control-action" disabled={disabled}
            onClick={() => continueHere(onHandoffHarness)}>在其他主机继续</button>
        </div>}
        {onQueue && <button type="button" className="write-control-action" data-testid="queue-to-original"
          disabled={disabled || !hasDraft || acquiring} onClick={() => void onQueue()}>发送到原窗口</button>}
        {onControl && <button type="button" className="write-control-action" data-testid="write-control-action"
          disabled={!acquiring && (disabled || stopping)} onClick={() => void handleControl()}>{acquiring ? '取消等待' : busy ? '请稍候…' : label}</button>}
        {confirming && <button type="button" className="link-btn" disabled={disabled} onClick={() => setConfirmTurn(undefined)}>取消</button>}
        {!confirming && onFork && <button type="button" className="link-btn fork-session" disabled={disabled || acquiring}
          title={harnessWriterHeld ? '从最近完成的一轮创建分支，保留草稿和附件' : '保留历史和当前草稿，在分支中继续'}
          onClick={() => continueHere ? continueHere(() => void fork()) : void fork()}>
          <span>{hasDraft ? '带草稿创建分支' : '创建分支'}</span>
        </button>}
      </div>
    </div>
  )
}
