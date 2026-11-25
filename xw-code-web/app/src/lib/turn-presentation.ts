import type { ChatMessage } from './types.js'

/** Older DSH and Codex histories lack phases. Keep the last uninterrupted answer
 * together, including consecutive text fragments from a single response. */
export function turnAnswers(messages: ChatMessage[]): ChatMessage[] {
  const text = (message: ChatMessage) => message.role === 'assistant' && message.text.trim() !== ''
  const firstFinal = messages.findIndex(message => text(message) && message.assistantPhase === 'final_answer')
  if (firstFinal >= 0) return messages.slice(firstFinal).filter(message => text(message) && message.assistantPhase !== 'commentary')
  let last = messages.length - 1
  while (last >= 0 && (!text(messages[last]!) || messages[last]!.assistantPhase === 'commentary')) last--
  if (last < 0) return []
  let first = last
  while (first > 0 && text(messages[first - 1]!) && messages[first - 1]!.assistantPhase !== 'commentary') first--
  return messages.slice(first, last + 1)
}

function validClock(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8.64e15
}

export function turnTiming(messages: ChatMessage[], answers: ChatMessage[], startedAt?: number) {
  let start: number | undefined
  let end: number | undefined
  let duration: number | undefined
  for (const message of messages) {
    if (validClock(message.turnStartedAt)) start = message.turnStartedAt
    if (validClock(message.turnCompletedAt)) end = message.turnCompletedAt
    if (message.turnDurationMs !== undefined && Number.isFinite(message.turnDurationMs) && message.turnDurationMs >= 0) duration = message.turnDurationMs
  }
  if (start === undefined && validClock(startedAt)) start = startedAt
  const answerEnd = answers.at(-1)?.completedAt
  if (end === undefined && validClock(answerEnd)) end = answerEnd
  if (duration === undefined && start !== undefined && end !== undefined && end >= start) duration = end - start
  return { start, end, duration }
}
