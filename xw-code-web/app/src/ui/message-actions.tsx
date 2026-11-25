import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage, RemoteClient } from '../lib/types.js'
import { IconClipboard, IconShare, IconThumbDown, IconThumbUp } from './icons'
import { formatTokens } from './usage.js'

type FeedbackRating = 'positive' | 'negative'

interface MessageActionsProps {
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

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const textarea = document.createElement('textarea')
      textarea.value = text
      textarea.setAttribute('readonly', 'true')
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      const copied = document.execCommand('copy')
      document.body.removeChild(textarea)
      return copied
    } catch {
      return false
    }
  }
}

export function CompletionTime({ at }: { at?: number }) {
  if (at === undefined || !Number.isFinite(at)) return null
  const date = new Date(at)
  const clock = date.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return <time className="message-time" data-testid="message-time" dateTime={date.toISOString()}
    title={date.toLocaleString('zh-CN')}>{clock} 完成</time>
}

/** DSH-style copy / feedback / share bar under one completed assistant reply. */
export function MessageActions({ client, sessionId, messages, text, completedAt, replyId }: MessageActionsProps) {
  const [rating, setRating] = useState<FeedbackRating | undefined>(undefined)
  const [toast, setToast] = useState<string | undefined>(undefined)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    }
  }, [])

  const assistantMessages = useMemo(
    () => messages.filter(message => message.role === 'assistant'),
    [messages],
  )
  const usage = useMemo(
    () => assistantMessages.reduce((sum, message) => sum + usageTokens(message), 0),
    [assistantMessages],
  )

  const showToast = (message: string): void => {
    setToast(message)
    if (toastTimer.current !== null) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 1_600)
  }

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
      </div>
      <div className="message-action-meta">
        {usage > 0 ? (
          <span className="message-usage" data-testid="message-usage">
            用量 {formatTokens(usage)} tok
          </span>
        ) : null}
        <CompletionTime at={completedAt} />
      </div>
      {toast !== undefined ? (
        <span className="message-action-toast" data-testid="message-action-toast" role="status">
          {toast}
        </span>
      ) : null}
    </div>
  )
}
