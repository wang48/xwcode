import { Fragment, memo, useEffect, useId, useMemo, useReducer, useState, type ReactNode } from 'react'
import { turnAnswers, turnTiming } from '../lib/turn-presentation.js'
import { classifyTool, currentTurnActivity, type ActivityKind, type ProgressKind } from '../lib/turn-activity.js'
import type { ChatMessage, RemoteClient } from '../lib/types.js'
import { CompletionTime, MessageActions } from './message-actions'
import { CodexAsyncQuestions } from './CodexAsyncQuestions'
import {
  IconChevronRight,
  IconArchive,
  IconClipboard,
  IconFileText,
  IconHourglass,
  IconImage,
  IconMessageSquare,
  IconPaperPlane,
  IconPencil,
  IconSparkle,
  IconSearch,
  IconTerminal,
  IconUsers,
  IconWrench,
} from './icons'
import { Markdown } from './markdown'
import { MessageImageGallery } from './local-files'
import { ReasoningDetails, ToolDetails } from './Message'


interface Activity {
  id: string
  kind: ActivityKind
  message: ChatMessage
  verb: string
  detail: string
}

/** DSH-style past-tense phrasing used by the activity overview line. */
const SUMMARY_PHRASE: Record<ActivityKind, string> = {
  reasoning: '思考了',
  compaction: '压缩了上下文',
  plan: '更新了计划',
  search: '搜索了网页',
  image: '处理了图像',
  command: '执行了命令',
  read: '读取了文件',
  edit: '修改了文件',
  team: '创建了团队任务',
  message: '发送了消息',
  wait: '等待了子智能体',
  agent: '创建了子智能体',
  'agent-activity': '子智能体活动',
  tool: '调用了工具',
}

function firstLine(text: string, limit = 60): string {
  const line = text
    .split('\n')
    .map(part => part.trim())
    .find(part => part !== '')
  if (line === undefined) return ''
  return line.length > limit ? `${line.slice(0, limit)}…` : line
}

function extractPath(input: string | undefined): string | undefined {
  if (input === undefined || input.trim() === '') return undefined
  try {
    const parsed: unknown = JSON.parse(input)
    if (typeof parsed === 'object' && parsed !== null) {
      for (const key of ['file_path', 'path', 'filename', 'filePath']) {
        const value = (parsed as Record<string, unknown>)[key]
        if (typeof value === 'string' && value.trim() !== '') return value
      }
    }
  } catch {
    // tool input is not JSON — fall through to the raw text
  }
  const line = firstLine(input, 80)
  return line === '' ? undefined : line
}


function toolDetailText(message: ChatMessage): string {
  const path = extractPath(message.toolInput)
  const candidates = [
    message.toolDetail,
    path,
    message.toolCard,
    firstLine(message.toolInput ?? '', 80),
    message.text,
  ]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.trim() !== '') return candidate.replace(/\s+/g, ' ').trim()
  }
  return '—'
}

function buildActivities(messages: ChatMessage[]): Activity[] {
  const activities: Activity[] = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      const reasoning = message.reasoning ?? ''
      if (reasoning.trim() === '') continue
      const kind = message.activityKind ?? 'reasoning'
      activities.push({
        id: `${message.id}:${kind}`,
        kind,
        message,
        verb: kind === 'plan' ? '更新计划' : '思考',
        detail: firstLine(reasoning),
      })
      continue
    }
    if (message.role === 'tool') {
      const classified = classifyTool(message)
      activities.push({
        id: message.id,
        kind: classified.kind,
        message,
        verb: classified.verb,
        detail: toolDetailText(message),
      })
    }
  }
  return activities
}

/** "思考了 2 次，执行了命令，读取了文件，修改了文件等" — DSH wording. */
function activitySummary(activities: Activity[], active: boolean, streamingId?: string): string {
  const phrases: string[] = []
  let thinking = 0
  for (const activity of activities) {
    const message = activity.message
    const live = message.role === 'tool' ? message.toolState === 'running' :
      message.activityState === 'running' || message.id === streamingId
    if (active && live) {
      const phrase = '正在' + activity.verb
      if (!phrases.includes(phrase)) phrases.push(phrase)
      continue
    }
    if (activity.kind === 'reasoning') {
      thinking += 1
      continue
    }
    const phrase = SUMMARY_PHRASE[activity.kind]
    if (!phrases.includes(phrase)) phrases.push(phrase)
  }
  const ordered = thinking > 0 ? [`思考了 ${thinking} 次`, ...phrases] : phrases
  return ordered.slice(0, 5).join('，') + (ordered.length > 5 ? '等' : '')
}

function formatDuration(ms: number): string {
  if (ms < 1000) return '不到 1 秒'
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes > 0) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`
  return `${seconds} 秒`
}

function ActivityIcon({ kind }: { kind: ProgressKind }) {
  switch (kind) {
    case 'plan':
      return <IconClipboard size={15} />
    case 'compaction':
      return <IconArchive size={15} />
    case 'search':
      return <IconSearch size={15} />
    case 'image':
      return <IconImage size={15} />
    case 'answering':
    case 'commentary':
      return <IconMessageSquare size={15} />
    case 'reasoning':
      return <IconSparkle size={15} />
    case 'read':
      return <IconFileText size={15} />
    case 'command':
      return <IconTerminal size={15} />
    case 'edit':
      return <IconPencil size={15} />
    case 'team':
      return <IconClipboard size={15} />
    case 'message':
      return <IconPaperPlane size={15} />
    case 'wait':
      return <IconHourglass size={15} />
    case 'agent':
    case 'agent-activity':
      return <IconUsers size={15} />
    default:
      return <IconWrench size={15} />
  }
}

export function WaitingLabel({ label, kind = 'wait', waitingForUser }: {
  label: string; kind?: ProgressKind; waitingForUser: boolean
}) {
  return <>
    <span className="turn-progress-icon" data-animated={!waitingForUser} aria-hidden="true"><ActivityIcon kind={kind} /></span>
    <span className={waitingForUser ? undefined : 'working-text'}>{label}</span>
  </>
}

// The status may itself be a disclosure button. Keep usage independently tappable.
export function TurnStatusRow({ children, usageSlot }: { children: ReactNode; usageSlot?: ReactNode }) {
  return usageSlot ? <div className="turn-status-row">{children}{usageSlot}</div> : children
}

function TurnStatus({
  awaitingSync, running, failed, statusLabel, waitingForUser, phase, collapsed, hasProcess, timing, onToggle, controls,
}: {
  awaitingSync?: boolean
  running: boolean
  failed?: boolean
  statusLabel?: string
  waitingForUser: boolean
  phase?: ProgressKind
  collapsed: boolean
  hasProcess: boolean
  timing: ReturnType<typeof turnTiming>
  onToggle: () => void
  controls: string
}) {
  const [, tick] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    if (!running || timing.start === undefined) return
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [running, timing.start])
  const elapsed = running && timing.start !== undefined ? Date.now() - timing.start : timing.duration
  const duration = elapsed !== undefined && elapsed >= 0 ? `用时 ${formatDuration(elapsed)}` : ''
  const active = Boolean(running || awaitingSync || statusLabel)
  if (!active && !duration && !hasProcess) return null
  const props = {
    className: 'turn-status', 'data-testid': 'turn-status',
    'data-state': failed ? 'failed' : waitingForUser ? 'waiting' : awaitingSync ? 'syncing' : active ? 'running' : 'done',
    'data-phase': failed ? 'failed' : active ? phase ?? 'waiting' : 'done',
  }
  const content = <>
    <span className="turn-status-label">
      {active ? <>
        <WaitingLabel label={statusLabel ?? '正在处理'} kind={phase} waitingForUser={waitingForUser} />
        {duration && <span className="turn-elapsed"> · {duration}</span>}
      </> : duration || '查看处理过程'}
    </span>
    {hasProcess && <IconChevronRight className="chev turn-status-chev" size={13} />}
  </>
  return hasProcess ? (
    <button type="button" {...props} data-collapsed={collapsed} aria-expanded={!collapsed}
      aria-controls={controls} title={collapsed ? '展开处理过程' : '收起处理过程'} onClick={onToggle}>
      {content}
    </button>
  ) : <div {...props}>{content}</div>
}

function ActivityRow({
  activity,
  expanded,
  reasoningStreaming, working,
  onToggle,
}: {
  activity: Activity
  expanded: boolean
  reasoningStreaming: boolean
  working: boolean
  onToggle: () => void
}) {
  const isTool = activity.message.role === 'tool'
  const state = isTool ? (activity.message.toolState ?? 'completed') :
    activity.message.activityState ?? (reasoningStreaming ? 'running' : 'completed')

  return (
    <div
      className={expanded ? 'activity-item expanded' : 'activity-item'}
      data-kind={activity.kind}
      data-state={state}
      {...(isTool
        ? {
            'data-testid': 'chat-message',
            'data-role': 'tool',
            'data-message-id': activity.message.id,
            'data-tool-state': state,
          }
        : {})}
    >
      <button
        type="button"
        className="activity-row"
        data-testid="turn-activity-item"
        data-kind={activity.kind}
        data-state={state}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="activity-icon">
          <ActivityIcon kind={activity.kind} />
        </span>
        <span className="activity-text">
          <span className="activity-verb"><span className={working && state === 'running' ? 'working-text' : undefined}>{activity.verb}</span></span>
          <span className="activity-sep">·</span>
          <span className="activity-desc" title={activity.detail}>
            {activity.detail}
          </span>
        </span>
      </button>

      {expanded ? (
        <div className="activity-detail">
          {activity.kind === 'plan' ? <Markdown text={activity.message.reasoning ?? ''} /> : activity.kind === 'reasoning' ? (
            <ReasoningDetails
              text={activity.message.reasoning ?? ''}
              streaming={reasoningStreaming}
            />
          ) : (
            <ToolDetails message={activity.message} summary={activity.detail} />
          )}
        </div>
      ) : null}
    </div>
  )
}

export interface AssistantTurnProps {
  usageSlot?: ReactNode
  failed?: boolean
  awaitingSync?: boolean
  statusLabel?: string
  waitingForUser?: boolean
  startedAt?: number
  client: RemoteClient | undefined
  sessionId: string | undefined
  messages: ChatMessage[]
  running: boolean
  streamingId: string | undefined
}

function AnswerSegment({ message, streaming }: { message: ChatMessage; streaming: boolean }) {
  return <div className="turn-body-segment" data-testid="chat-message" data-role="assistant" data-message-id={message.id}>
    {message.codexAsyncQuestions?.length ? <>
      {message.codexQuestionIntro && <Markdown text={message.codexQuestionIntro} streaming={streaming} />}
      <CodexAsyncQuestions questions={message.codexAsyncQuestions} />
    </> : <Markdown text={message.text} streaming={streaming} />}
    <MessageImageGallery text={message.text} streaming={streaming} />
  </div>
}

export const AssistantTurn = memo(function AssistantTurn({
  awaitingSync, statusLabel, waitingForUser = false, startedAt, client, sessionId, messages, running, failed, streamingId, usageSlot,
}: AssistantTurnProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [showProcess, setShowProcess] = useState<boolean>()
  const processId = useId()
  const active = Boolean(running || awaitingSync || statusLabel)
  const collapsed = !(showProcess ?? active)
  const answers = useMemo(() => turnAnswers(messages), [messages])
  const timing = useMemo(() => turnTiming(messages, answers, startedAt), [messages, answers, startedAt])
  const blocks = useMemo(() => {
    const result: ({ activities: Activity[] } | { segment: ChatMessage })[] = []
    const byMessage = new Map(buildActivities(messages).map(activity => [activity.message.id, activity]))
    const answerIds = new Set(answers.map(message => message.id))
    for (const message of messages) {
      const activity = byMessage.get(message.id)
      if (activity) {
        const previous = result.at(-1)
        if (previous && 'activities' in previous) previous.activities.push(activity)
        else result.push({ activities: [activity] })
      }
      if (message.role === 'assistant' && message.text.trim() && !answerIds.has(message.id)) result.push({ segment: message })
    }
    return result
  }, [messages, answers])
  const activity = active && !statusLabel ? currentTurnActivity(messages, streamingId) : undefined
  const processOnly = !active && answers.length === 0
  const completedAt = failed ? undefined : timing.end
  const status = (
    <TurnStatusRow key="status" usageSlot={active || (processOnly && completedAt === undefined) ? usageSlot : undefined}>
      <TurnStatus awaitingSync={awaitingSync} statusLabel={active ? statusLabel ?? activity?.label : undefined} waitingForUser={waitingForUser}
        running={running} failed={failed} phase={activity?.kind} hasProcess={blocks.length > 0}
        collapsed={collapsed} timing={timing} controls={processId} onToggle={() => setShowProcess(collapsed)} />
    </TurnStatusRow>
  )
  const content = (
    <Fragment key="content">
      {blocks.length > 0 && <div className="turn-content" data-testid="turn-process" id={processId} hidden={collapsed}>
        {blocks.map(block => 'activities' in block ? (
          <details key={block.activities[0].id} className="turn-activity" data-testid="turn-activity" open={!active || showProcess === true}>
            <summary className="turn-activity-summary" data-testid="turn-activity-summary">
              <IconChevronRight className="chev" size={13} />
              <span className="turn-activity-summary-text">{activitySummary(block.activities, active, streamingId)}</span>
            </summary>
            <div className="turn-activity-list">
              {!collapsed && block.activities.map(activity => (
                <ActivityRow key={activity.id} activity={activity} expanded={expanded[activity.id] === true}
                  working={active && !waitingForUser}
                  reasoningStreaming={active && !waitingForUser && activity.kind === 'reasoning' && activity.message.id === streamingId}
                  onToggle={() => setExpanded(current => ({ ...current, [activity.id]: !current[activity.id] }))} />
              ))}
            </div>
          </details>
        ) : !collapsed && <div className="turn-body" key={block.segment.id}>
          <AnswerSegment message={block.segment} streaming={active && block.segment.id === streamingId} />
        </div>)}
      </div>}
      {answers.length > 0 && <div className="turn-content" data-testid="turn-content">
        <div className="turn-body" data-testid="turn-answer">
          {answers.map(message => <AnswerSegment key={message.id} message={message} streaming={active && message.id === streamingId} />)}
        </div>
        {!active && <MessageActions client={client} sessionId={sessionId} messages={messages} completedAt={completedAt} usageSlot={usageSlot}
          replyId={answers.at(-1)?.id} text={answers.map(message => message.text).join('\n\n')} />}
      </div>}
      {processOnly && completedAt !== undefined &&
        <div className="message-actions">{usageSlot}<CompletionTime at={completedAt} /></div>}
    </Fragment>
  )
  return <div className="msg-group" role="group" aria-label="助手回复" data-testid="assistant-turn" data-collapsed={collapsed}>
    <div className="msg-group-body">
      {active ? [content, status] : [status, content]}
    </div>
  </div>
}, (previous, next) => {
  // Grouping recreates the arrays for every delta, but untouched rows are immutable.
  return previous.client === next.client && previous.sessionId === next.sessionId &&
    previous.running === next.running && previous.streamingId === next.streamingId &&
    previous.statusLabel === next.statusLabel && previous.waitingForUser === next.waitingForUser &&
    previous.awaitingSync === next.awaitingSync && previous.startedAt === next.startedAt &&
    previous.usageSlot === next.usageSlot && previous.messages.length === next.messages.length &&
    previous.messages.every((message, index) => message === next.messages[index])
})
