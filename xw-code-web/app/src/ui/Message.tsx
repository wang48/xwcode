import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { codexClipboardMediaType } from '@dsh-remote/client-core'
import { useFileContext } from './file-context'
import { AttachmentPreview } from './file-preview'
import type { ChatMessage, ImageReference } from '../lib/types.js'
import { codexQuestionReplies } from '../lib/codex-question-reply.js'
import {
  IconAlertCircle,
  IconCheck,
  IconChevronRight,
  IconPaperPlane,
  IconTerminal,
  IconUsers,
  IconWrench,
} from './icons'
import { Markdown } from './markdown'
import { codexMessageText } from './codex-message-text'
import { UserMessageActions } from './message-actions'
import { ImageGallery, MessageImageGallery } from './local-files'

const TOOL_STATE_LABEL: Record<NonNullable<ChatMessage['toolState']>, string> = {
  running: '运行中',
  completed: '已完成',
  failed: '失败',
}

function reasoningLength(text: string): number {
  return text.replace(/\s+/g, '').length
}

function ToolStatusIcon({ state, kind }: { state: NonNullable<ChatMessage['toolState']>; kind: string }) {
  const ToolIcon = kind === 'bash' || kind === 'shell' ? IconTerminal : IconWrench
  return (
    <span className="tool-status-icon" data-state={state}>
      <ToolIcon size={13} aria-hidden="true" />
    </span>
  )
}

function logScrollKey(element: HTMLElement): string {
  return `${element.closest<HTMLElement>('[data-activity-id]')?.dataset.activityId ?? ''}\0${element.dataset.logScroll}`
}

/** Leave the native summary in place. A closed log needs no output DOM,
 * Markdown parser or image gallery. Keep only scroll offsets between opens. */
export function ToolDisclosure({ kind, state, defaultOpen = false, collapsed = false, summary, children }: {
  kind: 'turn-activity' | 'tool-card'
  state?: ChatMessage['toolState']
  defaultOpen?: boolean
  collapsed?: boolean
  summary: ReactNode
  children: () => ReactNode
}) {
  const details = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(defaultOpen)
  const offsets = useRef(new Map<string, { top: number; left: number }>())
  const visible = open && !collapsed
  useLayoutEffect(() => {
    const node = details.current!
    // Completion can change the default before the native toggle event fires.
    if (node.open !== open) return setOpen(node.open)
    if (!visible || !offsets.current.size) return
    for (const element of node.querySelectorAll<HTMLElement>('[data-log-scroll]')) {
      const position = offsets.current.get(logScrollKey(element))
      if (position) element.scrollTo(position.left, position.top)
    }
  }, [defaultOpen, open, visible])
  return (
    <details ref={details} className={kind} data-testid={kind} data-state={state} open={defaultOpen}
      onToggle={event => {
        if (event.currentTarget === event.target) setOpen(event.currentTarget.open)
      }}
      onScrollCapture={event => {
        const element = event.target
        if (!event.currentTarget.open || !visible || !(element instanceof HTMLElement) || !element.dataset.logScroll) return
        const key = logScrollKey(element)
        if (element.scrollTop || element.scrollLeft) offsets.current.set(key, { top: element.scrollTop, left: element.scrollLeft })
        else offsets.current.delete(key)
      }}>
      {summary}
      {visible && children()}
    </details>
  )
}

/** Shared body of a tool call (toolCard/input/output/error). */
function ToolBodySections({ message, summary }: { message: ChatMessage; summary?: string }) {
  // A Codex timeline event can project the same short description into both
  // its name and its output. The expanded activity row already shows it in full.
  const repeatsSummary = summary !== undefined && message.toolOutput === summary &&
    message.text === summary && message.toolInput === undefined && message.toolState !== 'failed' &&
    message.toolError === undefined
  const hasDetails = message.toolCard !== undefined || message.toolInput !== undefined ||
    message.toolOutput !== undefined || message.toolError !== undefined

  return (
    <>
      {message.toolCard !== undefined && message.toolCard !== summary ? (
        <p className="tool-card-text">{message.toolCard}</p>
      ) : null}

      {message.toolInput !== undefined ? (
        <section className="tool-section">
          <div className="tool-section-label">输入</div>
          <pre className="tool-pre" data-testid="tool-input" data-log-scroll="input">
            {message.toolInput}
          </pre>
        </section>
      ) : null}

      {message.toolOutput !== undefined && !repeatsSummary ? (
        <section className="tool-section">
          <div className="tool-section-label">输出</div>
          <pre className="tool-pre" data-testid="tool-output" data-log-scroll="output">
            {message.toolOutput}
          </pre>
        </section>
      ) : null}

      {message.toolError !== undefined ? (
        <section className="tool-section">
          <div className="tool-section-label">错误</div>
          <pre className="tool-pre tool-error-pre" data-testid="tool-error" data-log-scroll="error">
            {message.toolError}
          </pre>
        </section>
      ) : null}

      {!hasDetails && summary === undefined ? <div className="tool-empty">没有更多详情</div> : null}
    </>
  )
}

/** Expanded content under the activity's existing icon and description. */
export function ToolDetails({ message, summary }: { message: ChatMessage; summary: string }) {
  const state = message.toolState ?? 'completed'

  return (
    <div className="activity-tool-detail" data-testid="tool-card" data-state={state}>
      <div className="activity-tool-meta" data-testid="tool-summary">
        <span>{TOOL_STATE_LABEL[state]}</span>
        {message.toolKind && message.toolKind !== summary && <code>{message.toolKind}</code>}
      </div>
      {message.text && message.text !== summary && message.text !== message.toolKind &&
        <p className="tool-card-text">{message.text}</p>}
      {message.toolDetail && message.toolDetail !== summary && message.toolDetail !== message.text &&
        <p className="tool-card-text">{message.toolDetail}</p>}
      <ToolBodySections message={message} summary={summary} />
      <ImageGallery message={message} />
    </div>
  )
}

/** Static reasoning detail used inside an expanded turn activity row. */
export function ReasoningDetails({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className="reasoning-block reasoning-static" data-testid="reasoning-block">
      <div className="reasoning-summary reasoning-summary-static" data-testid="reasoning-summary">
        <span className="reasoning-label"><span className={streaming ? 'working-text' : undefined}>思考</span> · {reasoningLength(text)} 字</span>
      </div>
      <div className="reasoning-text" data-log-scroll="reasoning">
        {text}
        {streaming ? <span className="typing-cursor" aria-hidden="true" /> : null}
      </div>
    </div>
  )
}

/**
 * Collapsed chain-of-thought block. Uses native <details> so the browser owns
 * the open/closed state (it survives streaming re-renders because the element
 * keeps its identity). Streams show a "思考中…" summary.
 */
function ReasoningBlock({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <details className="reasoning-block" data-testid="reasoning-block" data-streaming={streaming ? 'true' : 'false'}>
      <summary className="reasoning-summary" data-testid="reasoning-summary">
        <IconChevronRight className="chev" size={13} />
        <span className="reasoning-label">
          {streaming ? <span className="working-text">正在思考</span> : `思考 · ${reasoningLength(text)} 字`}
        </span>
      </summary>
      <div className="reasoning-text">
        {text}
        {streaming ? <span className="typing-cursor" aria-hidden="true" /> : null}
      </div>
    </details>
  )
}

function ToolMessage({ message }: { message: ChatMessage }) {
  const state = message.toolState ?? 'completed'
  const label = TOOL_STATE_LABEL[state]
  const kind = message.toolKind ?? 'tool'

  return (
    <div
      className="msg msg-tool"
      data-testid="chat-message"
      data-role="tool"
      data-message-id={message.id}
      data-tool-state={state}
    >
      <ToolDisclosure kind="tool-card" state={state} summary={
        <summary className="tool-summary" data-testid="tool-summary">
          <IconChevronRight className="chev" size={13} />
          <ToolStatusIcon state={state} kind={kind} />
          <span className="tool-kind">{kind}</span>
          <span className="tool-name" title={message.text}>
            {message.text}
          </span>
          <span className={`tool-badge ${state}`}>
            <span className={state === 'running' ? 'working-text' : undefined}>{label}</span>
          </span>
          {message.toolDetail !== undefined ? (
            <span className="tool-detail" title={message.toolDetail}>
              {message.toolDetail}
            </span>
          ) : null}
        </summary>
      }>
        {() => <div className="tool-body">
          <ToolBodySections message={message} />
        </div>}
      </ToolDisclosure>
    </div>
  )
}

export interface MessageProps {
  message: ChatMessage
  /** True only for the message currently receiving streaming deltas. */
  streaming?: boolean
}

function AttachmentThumbnail({ name, reference }: { name: string; reference?: ImageReference }) {
  const { client, sessionId } = useFileContext()
  const ref = useRef<HTMLSpanElement>(null)
  const [uri, setUri] = useState('')
  const [failed, setFailed] = useState(false)
  const { attachmentId, mediaType, width, height, bytes, name: attachmentName } = reference ?? {}
  useEffect(() => {
    let active = true
    setUri('')
    setFailed(false)
    if (!ref.current || !sessionId || !client) return
    const read = attachmentId && client.sessionImage
      ? () => client.sessionImage!(sessionId, { attachmentId, mediaType, width, height, bytes, name: attachmentName })
      : sessionId.startsWith('codex:') && client.clipboardImage ? () => client.clipboardImage!(sessionId, name) : undefined
    if (!read) return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      read().then(value => {
        if (active) setUri(value)
      }).catch(() => { if (active) setFailed(true) })
    }, { rootMargin: '200px' })
    observer.observe(ref.current)
    return () => { active = false; observer.disconnect() }
  }, [client, sessionId, name, attachmentId, mediaType, width, height, bytes, attachmentName])
  return <span ref={ref}>{uri ? <AttachmentPreview src={uri} name={name} /> : failed ? name + '（原图不可用）' : name}</span>
}

function ClaudePermission({ message }: { message: ChatMessage }) {
  const { client, sessionId } = useFileContext()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const request = message.claudePermission
  const respond = async (allow: boolean) => {
    if (!client?.respondClaudePermission || !sessionId || !request || pending) return
    setPending(true)
    setError('')
    try {
      await client.respondClaudePermission(sessionId, request.handle, allow)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法提交权限选择。')
    } finally {
      setPending(false)
    }
  }
  return <section className="claude-permission" aria-label="Claude 权限请求">
    <strong>{message.noticeSummary || 'Claude 请求执行操作'}</strong>
    <pre>{message.text}</pre>
    {request && client?.respondClaudePermission && <div>
      <button disabled={pending} onClick={() => void respond(false)}>拒绝</button>
      {request.canAllow && <button disabled={pending} onClick={() => void respond(true)}>允许一次</button>}
    </div>}
    {error && <span role="alert">{error}</span>}
  </section>
}

export const Message = memo(function Message({ message, streaming = false }: MessageProps) {
  const { sessionId } = useFileContext()
  if (message.role === 'tool') {
    return <ToolMessage message={message} />
  }

  if (message.role === 'notice' && message.noticeKind === 'claude-permission') return <ClaudePermission message={message} />
  if (message.role === 'notice' && message.noticeKind === 'dsh-error') {
    return <p className="codex-turn-error" role="alert" data-testid="dsh-turn-error" data-message-id={message.id}>{message.text}</p>
  }
  if (message.role === 'notice' && message.noticeKind === 'claude-error') {
    return <p className="codex-turn-error" role="alert" data-testid="claude-turn-error">{message.text}</p>
  }
  if (message.role === 'notice' && message.noticeKind === 'codex-usage-limit') {
    return <p className="codex-turn-error" data-testid="codex-turn-error" data-message-id={message.id}>
      {message.text}{' '}
      <a href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noopener noreferrer">查看 Codex 用量</a>
    </p>
  }
  if (message.role === 'notice') {
    const senderId = (message.senderId ?? '').trim()
    const shortId = senderId.length > 8 ? senderId.slice(0, 8) : senderId
    const kind = message.noticeKind ?? 'notice'
    const isSubagent = kind === 'subagent-settled'
    const isAgentMessage = kind === 'agent-message'
    const title = isSubagent ? '子智能体已完成' : isAgentMessage ? '智能体消息' : `通知 · ${kind}`
    const NoticeIcon = isSubagent ? IconUsers : isAgentMessage ? IconPaperPlane : IconWrench
    const noticeSummary = (message.noticeSummary ?? '').trim()
    return (
      <details
        className="msg-notice"
        data-testid="subagent-notice"
        data-kind={kind}
        data-message-id={message.id}
        title={noticeSummary !== '' ? noticeSummary : title}
      >
        <summary className="notice-summary" data-testid="subagent-notice-summary">
          <span className="notice-icon">
            <NoticeIcon size={15} />
          </span>
          <span className="notice-title">{title}</span>
          {shortId !== '' ? <code className="notice-id">{shortId}</code> : null}
          <span className="notice-hint" title={noticeSummary !== '' ? noticeSummary : '查看摘要'}>
            {noticeSummary !== '' ? noticeSummary : '查看摘要'}
          </span>
          <IconChevronRight className="chev notice-chev" size={14} />
        </summary>
        <div className="notice-body" data-testid="subagent-notice-body">
          {message.text.trim() !== '' ? (
            <Markdown text={message.text} />
          ) : (
            <p className="notice-empty">没有可展示的摘要</p>
          )}
        </div>
      </details>
    )
  }

  if (message.role === 'user') {
    const body = message.text.trimEnd()
    const replies = codexQuestionReplies(sessionId, body)?.map(({ question, answer }) => ({
      question: codexMessageText(question), answer: codexMessageText(answer),
    }))
    const visibleText = replies ? replies.map(({ question, answer }) => `${question}\n${answer}`).join('\n\n')
      : sessionId?.startsWith('codex:') ? codexMessageText(body) : body
    const content = replies ? <dl className="codex-question-reply" aria-label="提问与回复">
      {replies.map(({ question, answer }, index) => <div key={index}>
        <dt>{question}</dt>
        <dd>{answer}</dd>
      </div>)}
    </dl> : body && <span className="user-message-text">{visibleText}</span>
    return (
      <div
        className="msg msg-user"
        role="group"
        aria-label="用户消息"
        data-testid="chat-message"
        data-role="user"
        data-message-id={message.id}
      >
        {message.attachments?.length ? <div className="msg-bubble msg-bubble-user user-message-stack">
          <div className="user-attachments">{message.attachments.map((file, index) => (
            <div key={index} className="user-attachment">
              {file.uri ? <AttachmentPreview src={file.uri} name={file.name} /> : file.reference || codexClipboardMediaType(file.name) ? <AttachmentThumbnail name={file.name} reference={file.reference} /> : file.name}
            </div>
          ))}</div>
          {content && <div className="msg-bubble msg-bubble-user user-attachment-caption">{content}</div>}
        </div> : <div className="msg-bubble msg-bubble-user">{content}</div>}
        <UserMessageActions text={visibleText} sentAt={message.createdAt} />
      </div>
    )
  }

  const reasoning = message.reasoning ?? ''
  const hasReasoning = reasoning.trim() !== ''
  const hasText = message.text.trim() !== ''
  // While only reasoning has arrived the cursor lives at the end of the
  // thinking block; once the answer starts it follows the markdown body.
  const reasoningStreaming = streaming && hasReasoning && !hasText
  const textStreaming = streaming && hasText

  return (
    <div
      className="msg msg-assistant"
      role="group"
      aria-label="助手回复"
      data-testid="chat-message"
      data-role="assistant"
      data-message-id={message.id}
    >
      <div className="msg-body">
        {hasReasoning ? <ReasoningBlock text={reasoning} streaming={reasoningStreaming} /> : null}
        {hasText ? <Markdown text={message.text} streaming={textStreaming} /> : null}
        {hasText ? <MessageImageGallery text={message.text} streaming={textStreaming} /> : null}
        {!hasText && !hasReasoning && streaming ? (
          <p className="md">
            <span className="typing-cursor" aria-hidden="true" />
          </p>
        ) : null}
      </div>
    </div>
  )
})

export { IconAlertCircle, IconCheck }
