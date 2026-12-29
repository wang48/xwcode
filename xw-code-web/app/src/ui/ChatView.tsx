import { Component, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type {
  AgentBackend,
  ChatMessage,
  ConnectionState,
  RemoteClient,
  SessionInfo,
  WorkspaceInfo,
} from '../lib/types.js'
import { backendLabel } from './backend.js'
import { AssistantTurn, TurnStatusRow, WaitingLabel } from './AssistantTurn'
import { Composer, type ComposerProps } from './Composer'
import { ClaudeAccessNotice } from './ClaudeAccessNotice'
import { CodexQuestions } from './CodexQuestions'
import { AsyncQuestionContext, useAsyncQuestions } from './CodexAsyncQuestions'
import { FileContextProvider } from './file-context'
import { FilePreviewProvider } from './file-preview'
import { Message } from './Message'
import { SessionStart } from './SessionStart'
import { IconArrowDown } from './icons'
import { useChromeAutoHide } from './useChromeAutoHide'
import { useMediaQuery } from './useMediaQuery.js'
import type { OutgoingTurn } from './outgoing-turn'

export interface ChatViewProps {
  client: RemoteClient
  session: SessionInfo | undefined
  recentSessions?: readonly SessionInfo[]
  onOpenRecent?: (sessionId: string) => void
  workspace: WorkspaceInfo | undefined
  backend?: AgentBackend
  messages: ChatMessage[]
  liveAssistantId?: string
  outgoing?: OutgoingTurn
  awaitingSync?: false | 'pending' | 'active'
  historyLoading: boolean
  historyError?: string
  cachedPreview?: boolean
  onRetryHistory?: () => void
  running: boolean
  connection: ConnectionState
  sendError?: string
  composer: ComposerProps
  onChromeAutoHide: (hidden: boolean) => void
  atBottom: boolean
  setAtBottom: (following: boolean) => void
  unread: boolean
  onSend: ComposerProps['onSend']
  onCancel: ComposerProps['onCancel']
}

type DisplayGroup =
  | { kind: 'single'; id: string; message: ChatMessage }
  | { kind: 'turn'; id: string; messages: ChatMessage[]; startedAt?: number; failed?: boolean }

/**
 * Group consecutive non-user/notice messages into a single assistant turn so the
 * UI keeps its thinking, tools and answer together. User
 * messages and subagent notices stay standalone and break assistant turns.
 */
function groupMessages(messages: ChatMessage[]): DisplayGroup[] {
  const groups: DisplayGroup[] = []
  let startedAt: number | undefined
  let turn: Extract<DisplayGroup, {kind: 'turn'}> | undefined
  for (const message of messages) {
    if (message.role === 'user' || message.role === 'notice') {
      if (message.role === 'user') {
        startedAt = message.createdAt
        turn = undefined
      } else if (message.noticeKind === 'dsh-error' && turn) {
        // Retain partial answers and tool details without labeling the turn as successful.
        turn.failed = true
        turn = undefined
      }
      groups.push({ kind: 'single', id: `${message.role}-${message.id}`, message })
      continue
    }
    const last = groups[groups.length - 1]
    if (last !== undefined && last.kind === 'turn') {
      last.messages.push(message)
    } else {
      turn = { kind: 'turn', id: `turn-${message.id}`, messages: [message], startedAt }
      groups.push(turn)
    }
  }
  return groups
}

interface HistoryListProps {
  children: ReactNode
  groups: DisplayGroup[]
  renderGroup: (group: DisplayGroup, index: number) => ReactNode
  viewport: RefObject<HTMLDivElement | null>
  following: RefObject<boolean>
  sessionId?: string
  messages: ChatMessage[]
  refreshing: boolean
}

type ReadingAnchor = { id: string; offset: number }
type ReadingPosition = ReadingAnchor[] | { distanceFromEnd: number }

// scrollTop may be fractional while the two heights are rounded.
function reachedEnd(element: HTMLElement) {
  return element.clientHeight > 0 && element.scrollHeight - element.scrollTop - element.clientHeight <= 1
}

// Start with the newest complete groups. In long conversations keep the
// rest as data until the reader scrolls up or asks to search the full DOM.
// A group keeps the answer, its tool calls and all its actions together.
const firstHistoryBatch = 8
const historyBatch = 16
const eagerHistoryLimit = 24
const autoFillLimit = 96
const autoFillCharacters = 32 * 1024
const batchCharacters = 8 * 1024

function groupCharacters(group: DisplayGroup) {
  if (group.kind === 'single') return group.message.text.length
  let size = 0
  for (const message of group.messages) {
    if (message.role === 'assistant') size += message.text.length
  }
  return size
}

// A handful of Markdown-heavy replies can create more layout and parser
// objects than many short turns. Don't eagerly mount their entire history.
function needsPaging(groups: DisplayGroup[]) {
  if (groups.length > autoFillLimit) return true
  let remaining = autoFillCharacters
  for (const group of groups) {
    remaining -= groupCharacters(group)
    if (remaining < 0) return true
  }
  return false
}

// One long answer can already fill several screens. Keep the whole answer
// and its question, then use actual scroll height to decide if more is needed.
function batchStart(groups: DisplayGroup[], end: number, count: number) {
  let start = end
  let remaining = batchCharacters
  while (start > 0 && end - start < count && remaining > 0) {
    remaining -= groupCharacters(groups[--start])
  }
  const previous = groups[start - 1]
  if (groups[start]?.kind === 'turn' && previous?.kind === 'single' && previous.message.role === 'user') start--
  return start
}

function initialHistoryWindow(groups: DisplayGroup[]) {
  const paged = needsPaging(groups)
  const start = paged ? batchStart(groups, groups.length, firstHistoryBatch)
    : groups.length > eagerHistoryLimit ? groups.length - firstHistoryBatch : 0
  return { groups, start, paged }
}

type HistoryWindow = ReturnType<typeof initialHistoryWindow>

class HistoryList extends Component<HistoryListProps, HistoryWindow> {
  state = initialHistoryWindow(this.props.groups)
  private frame?: number
  private batchPending = false
  private showAll = false

  static getDerivedStateFromProps({ groups }: HistoryListProps, previous: HistoryWindow) {
    if (groups === previous.groups) return null
    // New output must never push an already mounted question or a reader's
    // position out of the window. A cold preview can also grow at both ends.
    const first = previous.groups[previous.start]
    const index = first ? groups.findIndex(group => group.id === first.id) : -1
    const next = initialHistoryWindow(groups)
    if (index >= 0) next.start = Math.min(index, next.start)
    return next
  }

  scheduleHistory() {
    if (!this.state.start || this.frame !== undefined || this.batchPending) return
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      const { paged, start } = this.state
      const viewport = this.props.viewport.current
      if (!viewport || !start) return
      // Leave a viewport of scrollback ready even on tall desktop screens.
      if (!this.showAll && paged && viewport.scrollTop > viewport.clientHeight) return
      // Rendering a Markdown batch can span frames. Until it commits and
      // restores the anchor, scroll events still see the previous viewport.
      this.batchPending = true
      startTransition(() => this.setState(({ groups, paged, start }) => ({
        start: paged && !this.showAll ? batchStart(groups, start, historyBatch) : Math.max(0, start - historyBatch),
      }), () => {
        this.batchPending = false
        this.scheduleHistory()
      }))
    })
  }

  componentDidMount() {
    this.scheduleHistory()
  }

  componentWillUnmount() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
  }

  // An older tool or assistant message can change a turn's React key. Capture
  // visible message IDs before React replaces that turn's DOM.
  getSnapshotBeforeUpdate(previous: HistoryListProps, prior: HistoryWindow): ReadingPosition | null {
    const { viewport, following, sessionId, messages } = this.props
    const element = viewport.current
    if (!element || following.current || previous.sessionId !== sessionId) return null
    // A render-only batch prepends entire groups. No need to measure every
    // message, and even a viewport filled with tool details stays anchored.
    if (previous === this.props && prior.start > this.state.start) {
      return { distanceFromEnd: element.scrollHeight - element.scrollTop }
    }
    if (prior.start === this.state.start && (previous.messages === messages ||
        (!previous.refreshing && previous.messages[0]?.id === messages[0]?.id))) return null
    const bounds = element.getBoundingClientRect()
    const visible: ReadingAnchor[] = []
    for (const row of element.querySelectorAll<HTMLElement>('[data-message-id]')) {
      const rect = row.getBoundingClientRect()
      if (rect.top >= bounds.bottom) break
      if (rect.height && rect.bottom > bounds.top) {
        visible.push({ id: row.dataset.messageId!, offset: rect.top - bounds.top })
      }
    }
    return visible
  }

  componentDidUpdate(_previous: HistoryListProps, prior: HistoryWindow, visible?: ReadingPosition | null) {
    this.scheduleHistory()
    const element = this.props.viewport.current
    if (element && this.props.following.current && prior.start !== this.state.start) {
      element.scrollTop = element.scrollHeight
      return
    }
    if (!element || !visible) return
    if ('distanceFromEnd' in visible) {
      element.scrollTop = element.scrollHeight - visible.distanceFromEnd
      return
    }
    if (!visible.length) return
    const top = element.getBoundingClientRect().top
    for (const anchor of visible) {
      const row = element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`)
      if (!row || !row.getClientRects().length) continue
      const delta = row.getBoundingClientRect().top - top - anchor.offset
      if (Math.abs(delta) >= 1) element.scrollTop += delta
      break
    }
  }

  render() {
    const { groups, renderGroup, children } = this.props
    const { start, paged } = this.state
    return <div className="chat-inner" data-testid="message-list" data-long-history={paged || groups.length > eagerHistoryLimit || undefined}>
      {start > 0 && paged &&
        <button type="button" className="text-btn" data-testid="earlier-history" onClick={() => {
          this.showAll = true
          this.scheduleHistory()
        }}>{this.showAll ? '正在展开历史消息…' : '展开全部历史消息'}</button>}
      {groups.slice(start).map((group, index) => renderGroup(group, start + index))}
      {children}
    </div>
  }
}

export function ChatView({
  client,
  session,
  recentSessions,
  onOpenRecent,
  workspace,
  backend = 'harness',
  messages,
  liveAssistantId,
  outgoing,
  awaitingSync,
  historyLoading,
  historyError,
  cachedPreview,
  onRetryHistory,
  running,
  connection,
  sendError,
  composer,
  onChromeAutoHide,
  atBottom,
  setAtBottom,
  unread,
  onSend,
  onCancel,
}: ChatViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<HistoryList>(null)
  const atBottomRef = useRef(true)
  const paneSize = useRef<{ width: number; height: number } | null>(null)
  const followKeyboard = useRef(false)
  // Scroll events also follow image layout and history updates. Only a recent
  // reader gesture should allow them to fold the navigation.
  const userScrollUntil = useRef(0)
  const armUserScroll = () => { userScrollUntil.current = performance.now() + 400 }
  const { handleChromeScroll, resetChrome } = useChromeAutoHide(onChromeAutoHide)

  const displayGroups = useMemo(() => groupMessages(messages), [messages])
  const questions = useAsyncQuestions(messages, session?.sessionId, composer, client)
  const compactUsage = useMediaQuery('(max-width: 719px), (pointer: coarse) and (max-height: 540px)')
  const [usageAnchor, setUsageAnchor] = useState<HTMLSpanElement | null>(null)
  const showUsage = compactUsage && !!session && !composer.readOnly
  const usageSlot = useMemo(() => showUsage
    ? <span className="chat-usage-slot" ref={setUsageAnchor} /> : undefined, [showUsage])

  // Notices can trail a running turn; keep streaming state attached to the last
  // assistant turn rather than the last array item.
  const lastTurnIndex = useMemo(() => {
    for (let index = displayGroups.length - 1; index >= 0; index -= 1) {
      const group = displayGroups[index]
      if (group.kind === 'turn') {
        const last = group.messages.at(-1)
        const settledAnswer = !outgoing && last?.role === 'assistant' && last.completedAt !== undefined && last.assistantPhase !== 'commentary'
        return group.failed || settledAnswer || group.messages.some(message => message.turnCompletedAt !== undefined) ? -1 : index
      }
      if (group.message.role === 'user') break
    }
    return -1
  }, [displayGroups, outgoing])

  // Only the trailing assistant fragment can be streaming; this avoids putting
  // a cursor on an older answer while a tool call is running.
  const activeGroup = displayGroups[lastTurnIndex]
  const tail = activeGroup?.kind === 'turn' ? activeGroup.messages.at(-1) : undefined
  const streamingId = running && tail?.role === 'assistant' && tail.completedAt === undefined &&
    (tail.activityState === 'running' || (tail.activityState === undefined && tail.id === liveAssistantId)) ? tail.id : undefined
  const awaitingClaudeReply = backend === 'claude' && running && outgoing?.acknowledged && lastTurnIndex < 0
    ? outgoing.user.id : undefined
  const [slowClaudeTurn, setSlowClaudeTurn] = useState<string>()
  useEffect(() => {
    if (!awaitingClaudeReply) return
    const timer = window.setTimeout(() => setSlowClaudeTurn(awaitingClaudeReply), 45000)
    return () => window.clearTimeout(timer)
  }, [awaitingClaudeReply])
  let statusLabel: string | undefined
  if (outgoing?.stopping) statusLabel = '正在停止…'
  else if (composer.observedState === 'waitingApproval') statusLabel = '等待批准'
  else if (composer.observedState === 'waitingInput') statusLabel = '等待输入'
  else if (awaitingClaudeReply) statusLabel = slowClaudeTurn === awaitingClaudeReply
    ? '主机已收到消息，Claude 仍未回复。可继续等待或点停止。' : '消息已送达主机，等待 Claude 回复…'
  const waitingForUser = !outgoing?.stopping &&
    (composer.observedState === 'waitingApproval' || composer.observedState === 'waitingInput')
  let pendingLabel: string | undefined
  if (lastTurnIndex < 0 && (running || awaitingSync === 'active')) {
    pendingLabel = statusLabel ?? (outgoing && !outgoing.acknowledged && !outgoing.echo && !outgoing.started
      ? '正在发送…' : `等待 ${backendLabel(backend)} 回复…`)
  }

  // Before the first delta the pending status owns the single usage action.
  // A user message alone is not proof of an active turn (e.g. interrupted sends).
  const unconfirmed = awaitingSync === 'pending' && !running && connection === 'connected'
  let usageTurn: DisplayGroup | undefined
  if (usageSlot && !pendingLabel && !unconfirmed) {
    for (let i = displayGroups.length - 1; i >= 0; i--) {
      if (displayGroups[i].kind === 'turn') { usageTurn = displayGroups[i]; break }
    }
  }

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current
    if (element === null) return
    userScrollUntil.current = 0
    element.scrollTo({ top: element.scrollHeight, behavior })
    // An interrupted smooth jump must not consume a reply. A jump with no
    // distance left, however, won't dispatch a scroll event.
    if (behavior === 'smooth' && !reachedEnd(element)) return
    // A render can already have followed this resize before the observer runs.
    if (paneSize.current) {
      paneSize.current.width = element.clientWidth
      paneSize.current.height = element.clientHeight
    }
    atBottomRef.current = true
    setAtBottom(true)
  }, [setAtBottom])

  // Rotation, a keyboard and a changing composer can resize the pane without a
  // message. Only follow the latest reply for readers already at the end.
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const size = { width: element.clientWidth, height: element.clientHeight }
    paneSize.current = size
    const observer = new ResizeObserver(() => {
      if (size.height === element.clientHeight && size.width === element.clientWidth) return
      size.height = element.clientHeight
      size.width = element.clientWidth
      if (window.visualViewport && window.visualViewport.scale !== 1) return
      if (atBottomRef.current || (compactUsage && followKeyboard.current && document.activeElement?.closest('.composer-dock'))) scrollToBottom()
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      paneSize.current = null
    }
  }, [compactUsage, scrollToBottom])

  // Follow new content while the reader is parked at the bottom.
  useLayoutEffect(() => {
    if (atBottomRef.current) scrollToBottom()
  }, [messages, pendingLabel, historyError, usageAnchor, scrollToBottom])
  const outgoingId = outgoing?.user.id
  useEffect(() => {
    if (outgoingId) scrollToBottom()
  }, [outgoingId, scrollToBottom])

  // Jump to the newest message when switching sessions / loading history.
  useLayoutEffect(() => {
    atBottomRef.current = true
    setAtBottom(true)
    resetChrome()
    userScrollUntil.current = 0
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [session?.sessionId, resetChrome, setAtBottom])

  const handleScroll = (): void => {
    const element = scrollRef.current
    if (element === null) return
    if (element.scrollTop <= element.clientHeight) historyRef.current?.scheduleHistory()
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    const next = distance < 96
    const userScroll = performance.now() < userScrollUntil.current
    if (userScroll) followKeyboard.current = next
    handleChromeScroll(element, userScroll)
    if (atBottomRef.current !== next) {
      // Rotation or a shrinking pane can hide the last line before the
      // resize callback runs. A larger jump is a reader moving up, even
      // when a footer or the composer happens to resize in the same frame.
      const size = paneSize.current
      if (!next && !userScroll && size && (window.visualViewport?.scale ?? 1) === 1 &&
          (size.width !== element.clientWidth || (size.height !== element.clientHeight &&
            (compactUsage || element.scrollHeight - element.scrollTop - size.height < 96)))) return
      atBottomRef.current = next
    }
    // The follow threshold is deliberately generous. It does not mean the
    // last lines are visible, especially during an interrupted smooth jump.
    setAtBottom(reachedEnd(element))
  }

  const empty = messages.length === 0 && !pendingLabel
  // A shorter transcript, a collapsed tool or a taller pane can expose the
  // end without moving scrollTop. Only resume following at the actual end.
  useLayoutEffect(() => {
    const pane = scrollRef.current
    const content = pane?.firstElementChild
    if (atBottom || empty || !pane || !content) return
    const observer = new ResizeObserver(() => {
      if ((window.visualViewport?.scale ?? 1) !== 1 || !reachedEnd(pane)) return
      atBottomRef.current = true
      setAtBottom(true)
    })
    observer.observe(pane)
    observer.observe(content)
    return () => observer.disconnect()
  }, [atBottom, empty, session?.sessionId, setAtBottom])

  const waitingForFirstHistory = empty && historyLoading && !cachedPreview
  const agent = backendLabel(backend)
  const readOnly = composer.readOnly === true
  let emptyTitle = `与 ${agent} 对话`
  let emptyHint: string | undefined
  if (!session) {
    emptyTitle = connection === 'connected' ? '选择会话' : '连接主机'
    emptyHint = connection === 'connected' ? '打开已有会话，或新建一段对话。' : '选择一台主机，查看它的会话。'
  } else if (connection !== 'connected') {
    emptyTitle = connection === 'connecting' ? '正在连接主机…' : '主机未连接'
    emptyHint = '连接恢复后会自动载入这段会话。'
  } else if (historyError) {
    emptyTitle = '会话历史未同步'
  } else if (readOnly) {
    emptyTitle = sendError ? '未能载入会话' : '暂无历史消息'
  } else if (running) {
    emptyTitle = `等待 ${agent} 回复`
  }

  const showCachedStatus = cachedPreview && (connection !== 'connected' || Boolean(historyError))
  const historyStatus = (showCachedStatus || (historyError && connection === 'connected')) && (
    <div className="turn-status history-sync-status" role="status" data-testid="history-preview-status">
      <span>{[showCachedStatus && '正在显示本机缓存', historyError].filter(Boolean).join(' · ')}</span>
      {!historyLoading && connection === 'connected' && onRetryHistory &&
        <button className="text-btn" type="button" onClick={onRetryHistory}>重新同步</button>}
    </div>
  )

  const fileContext = useMemo(() => ({
    client,
    sessionId: session?.sessionId,
    workspacePath: workspace?.path,
    cwd: session?.cwd ?? workspace?.path,
  }), [client, session?.sessionId, workspace?.path, session?.cwd])

  return (
    <FileContextProvider value={fileContext}>
      <FilePreviewProvider>
        <AsyncQuestionContext.Provider value={questions}>
        <main className="chat-area" data-testid="chat-view">
      <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll} data-testid="chat-scroll"
        onTouchMove={event => {
          if (event.touches.length === 1) armUserScroll()
        }}
        onWheel={event => {
          if (!event.ctrlKey && event.deltaY !== 0) armUserScroll()
        }}
        onKeyDown={event => {
          if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) armUserScroll()
        }}
        onPointerDown={event => {
          const element = event.currentTarget
          if (event.pointerType === 'mouse' && event.clientX >= element.getBoundingClientRect().left + element.clientWidth) armUserScroll()
        }}
      >
        {waitingForFirstHistory ? (
          <div className="chat-empty">
            <span className="spinner lg" aria-label="正在加载会话" />
          </div>
        ) : empty && !session && connection === 'connected' && !compactUsage ? (
          <SessionStart recentSessions={recentSessions} onOpenRecent={onOpenRecent}
            onNewSession={composer.onNewSession} newSessionBusy={composer.newSessionBusy} />
        ) : empty ? (
          <div className="chat-empty">
            <div className="welcome">
              <h1>{emptyTitle}</h1>
              {emptyHint && <p>{emptyHint}</p>}
              {historyStatus}
              {usageSlot}
              {readOnly && connection === 'connected' && sendError && <p role="alert">{sendError}</p>}
            </div>
          </div>
        ) : (
          <HistoryList ref={historyRef} key={session?.sessionId} viewport={scrollRef} following={atBottomRef} sessionId={session?.sessionId}
            messages={messages} refreshing={historyLoading || Boolean(cachedPreview)} groups={displayGroups}
            renderGroup={(group, index) =>
              group.kind === 'single' ? (
                <Message key={group.id} message={group.message} />
              ) : (
                <AssistantTurn
                  key={group.id}
                  client={client}
                  sessionId={session?.sessionId}
                  usageSlot={group === usageTurn ? usageSlot : undefined}
                  messages={group.messages}
                  failed={group.failed}
                  startedAt={group.startedAt}
                  statusLabel={index === lastTurnIndex ? statusLabel : undefined}
                  waitingForUser={index === lastTurnIndex && waitingForUser}
                  awaitingSync={index === lastTurnIndex && awaitingSync === 'active'}
                  running={running && index === lastTurnIndex}
                  streamingId={index === lastTurnIndex ? streamingId : undefined}
                />
              )}>
            {historyStatus}
            {pendingLabel ? (
              <TurnStatusRow usageSlot={usageSlot}>
                <div className="turn-status" data-testid="turn-status" role="status" data-state={waitingForUser ? 'waiting' : awaitingSync ? 'syncing' : 'running'}>
                  <span className="turn-status-label"><WaitingLabel label={pendingLabel} waitingForUser={waitingForUser} /></span>
                </div>
              </TurnStatusRow>
            ) : unconfirmed ? (
              <TurnStatusRow usageSlot={usageSlot}>
                <div className="turn-status" role="status">历史已载入，暂时无法确认本轮状态。</div>
              </TurnStatusRow>
            ) : !usageTurn && usageSlot && <div className="message-actions">{usageSlot}</div>}
          </HistoryList>
        )}
      </div>

      {(session || connection === 'connected') && <div className="composer-dock" onFocusCapture={event => {
        const history = scrollRef.current
        if (!history || !event.target.matches('textarea, input, [contenteditable="true"]')) return
        // A pending scroll can be delivered after the keyboard resize. Sample
        // the actual reading position before resize handling uses either flag.
        const next = history.scrollHeight - history.scrollTop - history.clientHeight < 96
        userScrollUntil.current = 0
        followKeyboard.current = next
        atBottomRef.current = next
        setAtBottom(reachedEnd(history))
      }}>
        {!atBottom && messages.length > 0 ? (
          <button
            type="button"
            className="scroll-bottom-btn"
            data-unread={unread || undefined}
            title="回到最新消息"
            aria-label={unread ? '有新消息，回到最新消息' : '回到最新消息'}
            onClick={() => scrollToBottom(window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth')}
          >
            {unread && <span>有新消息</span>}
            <IconArrowDown size={16} />
          </button>
        ) : null}
        {connection === 'connected' && backend === 'codex' && session && <CodexQuestions client={client} sessionId={session.sessionId} />}
        {readOnly && composer.claudeAccess ? (
          <ClaudeAccessNotice key={composer.claudeAccess.hostId} {...composer.claudeAccess} />
        ) : readOnly ? (
          <p className="chat-readonly-note" data-testid="agent-readonly-notice">
            {composer.readOnlyReason ?? `只读会话。要继续对话，请在主机上打开 ${agent}。`}
          </p>
        ) : (
          <Composer key={composer.sessionId} {...composer} mobileUsageAnchor={compactUsage ? usageAnchor : undefined} error={sendError} onSend={onSend} onCancel={onCancel} />
        )}
      </div>}
    </main>
        </AsyncQuestionContext.Provider>
      </FilePreviewProvider>
    </FileContextProvider>
  )
}
