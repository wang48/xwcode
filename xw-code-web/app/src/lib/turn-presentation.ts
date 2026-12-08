import type { ChatMessage } from './types.js'

/** Older DSH and Codex histories lack phases. Keep the last uninterrupted answer
 * together, including consecutive text fragments from a single response. */
export function turnAnswers(messages: ChatMessage[]): ChatMessage[] {
  const text = (message: ChatMessage) => message.role === 'assistant' && message.text.trim() !== ''
  const question = (message: ChatMessage) => message.role === 'assistant' && Boolean(message.codexAsyncQuestions?.length)
  const firstFinal = messages.findIndex(message => text(message) && message.assistantPhase === 'final_answer')
  // Questions remain actionable after their turn finishes. Keep them outside
  // the collapsed process even if the native window sent them as commentary.
  if (firstFinal >= 0) return messages.filter((message, index) => question(message) ||
    index >= firstFinal && text(message) && message.assistantPhase !== 'commentary')
  let last = messages.length - 1
  while (last >= 0 && (!text(messages[last]!) || messages[last]!.assistantPhase === 'commentary')) last--
  if (last < 0) return messages.filter(question)
  let first = last
  while (first > 0 && text(messages[first - 1]!) && messages[first - 1]!.assistantPhase !== 'commentary') first--
  return messages.filter((message, index) => question(message) || index >= first && index <= last)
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
