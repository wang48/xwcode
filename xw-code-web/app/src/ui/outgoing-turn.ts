import { historyBytes, warmHistoryBytes } from '../lib/history-memory.js'
import type { ChatMessage, PromptImage } from '../lib/types.js'

export interface OutgoingTurn {
  user: ChatMessage
  historyIds: ReadonlySet<string>
  echo?: ChatMessage
  acknowledged: boolean
  started: boolean
  stopping: boolean
  finished: boolean
  /** The Host owns the transcript. Only the pending run/interrupt is still local. */
  statusOnly?: { echoId?: string; afterId?: string } | 'unmatched'
}

const emptyHistory: ReadonlySet<string> = new Set()
let nextId = 0
export function outgoingTurn(messages: ChatMessage[], text: string, images: PromptImage[] = []): OutgoingTurn {
  const createdAt = Date.now()
  return {
    user: {
      id: `local-user-${createdAt}-${++nextId}`, role: 'user', text, createdAt,
      attachments: images.map(image => ({ name: image.name, uri: `data:${image.mediaType};base64,${image.data}` })),
    },
    historyIds: new Set(messages.map(message => message.id)),
    acknowledged: false, started: false, stopping: false, finished: false,
  }
}

function outgoingBytes(turn: OutgoingTurn) {
  let bytes = historyBytes(turn)
  // historyBytes counts JSON-shaped fields. A Set's strings aren't enumerable.
  for (const id of turn.historyIds) {
    bytes += 32 + historyBytes(id)
    if (bytes > warmHistoryBytes) break
  }
  return bytes
}

function withoutInlineImages(message: ChatMessage): ChatMessage {
  if (!message.attachments?.some(file => file.uri?.startsWith('data:'))) return message
  return {
    ...message,
    attachments: message.attachments.map(file => file.uri?.startsWith('data:')
      ? { name: file.name, reference: file.reference } : file),
  }
}

/** Budget accepted background sends only. The visible prompt and in-flight requests are never evicted. */
export function trimOutgoing(turns: Map<string, OutgoingTurn>, active?: string) {
  let remaining = warmHistoryBytes
  for (const [id, turn] of [...turns].reverse()) {
    if (id === active || !turn.acknowledged || turn.statusOnly) continue
    let bytes = outgoingBytes(turn)
    if (bytes > remaining) {
      // Preserve the optimistic text, placement and attachment references ahead
      // of inline previews. The same message may still be in a live snapshot.
      const user = withoutInlineImages(turn.user)
      const echo = turn.echo && withoutInlineImages(turn.echo)
      if (user !== turn.user || echo !== turn.echo) {
        const compact = { ...turn, user, echo }
        turns.set(id, compact)
        bytes = outgoingBytes(compact)
      }
    }
    if (bytes <= remaining) remaining -= bytes
    else if (turn.finished) turns.delete(id)
    else {
      // A Harness turn can finish while unsubscribed. Keep one boundary so
      // fresh history can prove completion without matching an older answer.
      const statusOnly: OutgoingTurn['statusOnly'] = { echoId: turn.echo?.id }
      if (!turn.echo) for (const previous of turn.historyIds) statusOnly.afterId = previous
      const anchor = statusOnly.echoId ?? statusOnly.afterId
      turns.set(id, {
        ...turn, statusOnly: anchor && anchor.length > 400 ? 'unmatched' : statusOnly,
        echo: undefined, historyIds: emptyHistory,
        user: { id: turn.user.id, role: 'user', text: '' },
      })
    }
  }
}

export function echoesPrompt(turn: OutgoingTurn, message: ChatMessage): boolean {
  if (turn.statusOnly || message.role !== 'user' || turn.historyIds.has(message.id)) return false
  if (turn.echo) return message.id === turn.echo.id
  return message.text.trim() === turn.user.text && (!message.attachments?.length
    || message.attachments.length === turn.user.attachments?.length)
}

export function observeOutgoing(turn: OutgoingTurn, items: ChatMessage[]): OutgoingTurn | undefined {
  if (turn.statusOnly === 'unmatched') return turn
  if (turn.statusOnly) {
    const { echoId, afterId } = turn.statusOnly
    const boundary = afterId === undefined ? -1 : items.findIndex(message => message.id === afterId)
    if (afterId !== undefined && boundary < 0) return turn
    const user = items.findIndex((message, index) =>
      index > boundary && message.role === 'user' && (echoId === undefined || message.id === echoId))
    return user >= 0 && items.some((message, index) => index > user && message.turnCompletedAt !== undefined)
      ? undefined : turn
  }
  const index = items.findIndex(message => echoesPrompt(turn, message))
  const echo = index >= 0 ? items[index] : turn.echo
  const complete = index >= 0 && items.some((message, i) => i > index && message.turnCompletedAt !== undefined)
  const started = turn.started || items.some(message =>
    !turn.historyIds.has(message.id) && (message.role === 'assistant' || message.role === 'tool'))
  if ((turn.finished || complete) && echo) return undefined
  return echo !== turn.echo || started !== turn.started ? { ...turn, echo, started } : turn
}

/** Keep the local input ahead of its reply even if a reply frame arrives before its user echo. */
export function withOutgoingUser(messages: ChatMessage[], turn: OutgoingTurn | undefined): ChatMessage[] {
  if (!turn || turn.statusOnly) return messages
  const echo = messages.findIndex(message => echoesPrompt(turn, message))
  let insertion = messages.length
  while (insertion > 0 && !turn.historyIds.has(messages[insertion - 1].id)) insertion--
  let user = echo < 0 ? turn.echo ?? turn.user : messages[echo]
  if (!user.attachments?.length && turn.user.attachments?.length) user = { ...user, attachments: turn.user.attachments }
  if (echo >= 0 && echo <= insertion) {
    return user === messages[echo] ? messages : messages.map((message, index) => index === echo ? user : message)
  }
  return [...messages.slice(0, insertion), user,
    ...messages.slice(insertion, echo < 0 ? undefined : echo), ...(echo < 0 ? [] : messages.slice(echo + 1))]
}

/** A poll may still reflect the fork's inherited history after live frames for the new turn arrived. */
export function reconcileOutgoingSnapshot(previous: ChatMessage[], snapshot: ChatMessage[], turn?: OutgoingTurn): ChatMessage[] {
  if (!turn || turn.statusOnly || turn.finished || !previous.length) return snapshot
  const echo = snapshot.find(message => echoesPrompt(turn, message))
  if (turn.echo && !echo) return previous
  const isNewReply = (message: ChatMessage) => !turn.historyIds.has(message.id) && (message.role === 'assistant' || message.role === 'tool')
  if (previous.some(isNewReply) && !snapshot.some(isNewReply)) {
    return echo && !previous.some(message => message.id === echo.id) ? withOutgoingUser([...previous, echo], turn) : previous
  }
  return echo ? withOutgoingUser(snapshot, turn) : snapshot
}
