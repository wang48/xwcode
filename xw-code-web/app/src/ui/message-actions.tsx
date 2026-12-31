import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChatMessage, RemoteClient } from '../lib/types.js'
import { sessionBackendFromId } from '../lib/session-id.js'
import { IconClipboard, IconShare, IconThumbDown, IconThumbUp } from './icons'
import { formatMessageClock, formatMessageTimestamp } from './format'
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
  const clock = formatMessageClock(date)
  return <time className="message-time" data-testid={sent ? 'user-message-time' : 'message-time'} dateTime={date.toISOString()}
    title={formatMessageTimestamp(date)} aria-label={`${clock} ${sent ? '发送' : '完成'}`}>{clock}{!sent && <span> 完成</span>}</time>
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

// Feedback is persisted through the Harness API. Only one update can use
// the current server revision at a time, even if the reader switches votes.
function MessageFeedback({ client, sessionId, replyId, onError }: {
  client: RemoteClient; sessionId: string; replyId: string; onError: () => void
}) {
  const [rating, setRating] = useState<FeedbackRating | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  async function rate(next: FeedbackRating) {
    if (saving || rating === next) return
    setSaving(true)
    try {
      await client.setMessageFeedback(sessionId, replyId, next)
      setRating(next)
    } catch {
      onError()
    } finally {
      setSaving(false)
    }
  }
  return (['positive', 'negative'] as const).map(value => {
    const up = value === 'positive'
    const title = up ? '有帮助' : '没有帮助'
    return <button key={value} type="button"
      className={rating === value ? 'message-action-btn message-action-active' : 'message-action-btn'}
      data-testid={up ? 'message-feedback-up' : 'message-feedback-down'}
      title={title} aria-label={title} aria-pressed={rating === value}
      data-active={rating === value} disabled={saving} onClick={() => void rate(value)}>
      {up ? <IconThumbUp size={14} /> : <IconThumbDown size={14} />}
    </button>
  })
}

/** DSH-style copy / feedback / share bar under one completed assistant reply. */
export function MessageActions({ client, sessionId, messages, text, completedAt, replyId, usageSlot }: MessageActionsProps) {
  const { showToast, status } = useMessageToast()
  const sharing = useRef(false)
  const [sharePending, setSharePending] = useState(false)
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

  const handleShare = async (): Promise<void> => {
    if (sharing.current) return
    sharing.current = true
    setSharePending(true)
    try {
      const data = { text }
      if (typeof navigator.share !== 'function' ||
          (typeof navigator.canShare === 'function' && !navigator.canShare(data))) {
        await handleCopy(true)
        return
      }
      // Invoke during the click's user activation, before any async work.
      await navigator.share(data)
    } catch (error) {
      // Closing the system sheet is a normal choice, not a failed copy.
      if (!(error instanceof Error && error.name === 'AbortError')) showToast('分享失败，请使用复制按钮')
    } finally {
      sharing.current = false
      setSharePending(false)
    }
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
        {client && sessionId && replyId && sessionBackendFromId(sessionId) === 'harness' &&
          <MessageFeedback key={replyId} client={client} sessionId={sessionId} replyId={replyId}
            onError={() => showToast('反馈提交失败')} />}
        <button
          type="button"
          className="message-action-btn"
          data-testid="message-share"
          title="分享回复"
          aria-label="分享回复"
          disabled={sharePending}
          onClick={() => {
            void handleShare()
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
