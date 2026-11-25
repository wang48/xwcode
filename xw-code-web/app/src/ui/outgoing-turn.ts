import type { ChatMessage, PromptImage } from '../lib/types.js'

export interface OutgoingTurn {
  user: ChatMessage
  historyIds: Set<string>
  echo?: ChatMessage
  acknowledged: boolean
  started: boolean
  stopping: boolean
  finished: boolean
}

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

export function echoesPrompt(turn: OutgoingTurn, message: ChatMessage): boolean {
  if (message.role !== 'user' || turn.historyIds.has(message.id)) return false
  if (turn.echo) return message.id === turn.echo.id
  return message.text.trim() === turn.user.text && (!message.attachments?.length
    || message.attachments.length === turn.user.attachments?.length)
}

/** Keep the local input ahead of its reply even if a reply frame arrives before its user echo. */
export function withOutgoingUser(messages: ChatMessage[], turn: OutgoingTurn | undefined): ChatMessage[] {
  if (!turn) return messages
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
  if (!turn || turn.finished || !previous.length) return snapshot
  const echo = snapshot.find(message => echoesPrompt(turn, message))
  if (turn.echo && !echo) return previous
  const isNewReply = (message: ChatMessage) => !turn.historyIds.has(message.id) && (message.role === 'assistant' || message.role === 'tool')
  if (previous.some(isNewReply) && !snapshot.some(isNewReply)) {
    return echo && !previous.some(message => message.id === echo.id) ? withOutgoingUser([...previous, echo], turn) : previous
  }
  return echo ? withOutgoingUser(snapshot, turn) : snapshot
}
