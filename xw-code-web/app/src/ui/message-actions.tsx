import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChatMessage, RemoteClient } from '../lib/types.js'
import { IconClipboard, IconShare, IconThumbDown, IconThumbUp } from './icons'
import { formatTokens } from './usage.js'
import { copyText } from './clipboard'

type FeedbackRating = 'positive' | 'negative'

interface MessageActionsProps {
  usageSlot?: ReactNode
  client: RemoteClient | undefined
  sessionId: string | undefined
  messages: ChatMessage[]
  text: string
  completedAt?: number
  replyId?: string
}

function usageTokens(message: ChatMessage): number {
  const usage = message.usage
  if (usage === undefined) return 0
  if (usage.totalTokens !== undefined) return usage.totalTokens
  return (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.outputTokens ?? 0)
}

function MessageTime({ at, sent = false }: { at?: number; sent?: boolean }) {
  if (at === undefined || at <= 0 || !Number.isFinite(at)) return null
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return null
  const clock = date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return <time className="message-time" data-testid={sent ? 'user-message-time' : 'message-time'} dateTime={date.toISOString()}
    title={date.toLocaleString('zh-CN')} aria-label={`${clock} ${sent ? '发送' : '完成'}`}>{clock}{!sent && <span> 完成</span>}</time>
}

export function CompletionTime({ at }: { at?: number }) {
  return <MessageTime at={at} />
}

function useMessageToast() {
  const [toast, setToast] = useState<string | undefined>(undefined)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    }
  }, [])

  const showToast = (message: string): void => {
    setToast(message)
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 1_600)
  }
  const status = toast && <span className="message-action-toast" data-testid="message-action-toast" role="status">{toast}</span>
  return { showToast, status }
}

export function UserMessageActions({ text, sentAt }: { text: string; sentAt?: number }) {
  const { showToast, status } = useMessageToast()
  return <div className="user-message-actions">
    <MessageTime at={sentAt} sent />
    {text.trim() !== '' && <button type="button" className="message-action-btn" title="复制消息"
      data-testid="user-message-copy" aria-label="复制消息"
      onClick={async () => showToast(await copyText(text) ? '已复制' : '复制失败')}>
      <IconClipboard size={14} />
    </button>}
    {status}
  </div>
}

/** DSH-style copy / feedback / share bar under one completed assistant reply. */
export function MessageActions({ client, sessionId, messages, text, completedAt, replyId, usageSlot }: MessageActionsProps) {
  const [rating, setRating] = useState<FeedbackRating | undefined>(undefined)
  const { showToast, status } = useMessageToast()
  const assistantMessages = useMemo(
    () => messages.filter(message => message.role === 'assistant'),
    [messages],
  )
  const usage = useMemo(
    () => assistantMessages.reduce((sum, message) => sum + usageTokens(message), 0),
    [assistantMessages],
  )

  const handleCopy = async (share: boolean): Promise<void> => {
    const copied = await copyText(text)
    showToast(copied ? (share ? '已复制分享内容' : '已复制') : '复制失败')
  }

  const handleFeedback = (next: FeedbackRating): void => {
    if (client === undefined || sessionId === undefined || replyId === undefined) return
    const previous = rating
    setRating(next)
    void client
      .setMessageFeedback(sessionId, replyId, next)
      .catch(() => {
        setRating(previous)
        showToast('反馈提交失败')
      })
  }

  if (text.trim() === '' || assistantMessages.length === 0) return null

  return (
    <div className="message-actions" data-testid="message-actions">
      <div className="message-action-buttons">
        <button
          type="button"
          className="message-action-btn"
          data-testid="message-copy"
          title="复制回复"
          aria-label="复制回复"
          onClick={() => {
            void handleCopy(false)
          }}
        >
          <IconClipboard size={14} />
        </button>
        <button
          type="button"
          className={
            rating === 'positive' ? 'message-action-btn message-action-active' : 'message-action-btn'
          }
          data-testid="message-feedback-up"
          data-active={rating === 'positive'}
          title="有帮助"
          aria-label="有帮助"
          aria-pressed={rating === 'positive'}
          onClick={() => handleFeedback('positive')}
        >
          <IconThumbUp size={14} />
        </button>
        <button
          type="button"
          className={
            rating === 'negative' ? 'message-action-btn message-action-active' : 'message-action-btn'
          }
          data-testid="message-feedback-down"
          data-active={rating === 'negative'}
          title="没有帮助"
          aria-label="没有帮助"
          aria-pressed={rating === 'negative'}
          onClick={() => handleFeedback('negative')}
        >
          <IconThumbDown size={14} />
        </button>
        <button
          type="button"
          className="message-action-btn"
          data-testid="message-share"
          title="分享回复"
          aria-label="分享回复"
          onClick={() => {
            void handleCopy(true)
          }}
        >
          <IconShare size={14} />
        </button>
        {usageSlot}
      </div>
      <div className="message-action-meta">
        {usage > 0 ? (
          <span className="message-usage" data-testid="message-usage">
            用量 {formatTokens(usage)} tok
          </span>
        ) : null}
        <CompletionTime at={completedAt} />
      </div>
      {status}
    </div>
  )
}
