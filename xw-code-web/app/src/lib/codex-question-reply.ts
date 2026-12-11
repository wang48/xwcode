import type { ChatMessage } from './types.js'
import { codexAgentMessageText } from '@dsh-remote/client-core'
import { parse, postprocess, preprocess } from 'micromark'
import { parseReplies, replyStart, replyEnd } from './codex-question-envelope.js'

interface QuestionReply {
  question: string
  answer: string
}

/** Keep surrounding Markdown verbatim. A question or option is redundant only as a complete line. */
function questionIntro(rawText: string, questions: NonNullable<ChatMessage['codexAsyncQuestions']>): string | undefined {
  if (!rawText.trim()) return
  const labels = new Set(questions.flatMap(({ title, options }) => [title.trim(), ...options.map(option => option.trim())]))
  const lines = rawText.match(/[^\n]*(?:\n|$)/g) ?? []
  const duplicates = new Set<number>()
  lines.forEach((line, index) => {
    const trimmed = line.trim()
    if (labels.has(trimmed) || labels.has(trimmed.replace(/^(?:[-*+•]|\d+[.)])[ \t]+/, ''))) duplicates.add(index)
  })
  if (!duplicates.size) return rawText
  if (/[`~<\t]|(?:^|\n) {4}/.test(rawText)) {
    const tokens = postprocess(parse().document().write(preprocess()(rawText, undefined, true)))
    for (const [event, token] of tokens) {
      if (event !== 'enter' || !['codeFenced', 'codeIndented', 'codeText', 'htmlFlow'].includes(token.type)) continue
      const last = token.end.column === 1 ? token.end.line - 1 : token.end.line
      for (let line = token.start.line; line <= last; line++) duplicates.delete(line - 1)
    }
    if (!duplicates.size) return rawText
  }
  const intro = lines.filter((_, index) => !duplicates.has(index)).join('')
    .replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '')
  return intro.trim() ? intro : undefined
}

export function codexAssistantContent(rawText: string, value: unknown, itemId?: string, delivery?: string):
    Pick<ChatMessage, 'text' | 'codexAsyncQuestions' | 'codexQuestionIntro'> {
  const text = codexAgentMessageText(rawText, value)
  if (!Array.isArray(value) || (delivery !== undefined && delivery !== 'async')) return { text }
  const codexAsyncQuestions = value.flatMap((question, index) => {
    if (!question || typeof question.title !== 'string' || !question.title.trim()) return []
    // The original array index and native item id stay the same across live events and history.
    if (!itemId?.trim()) return []
    const id = JSON.stringify(['request_user_input_async', itemId, index])
    // Older XW clients addressed answers by this field instead of the item/index pair.
    const legacyId = [question.questionItemId, question.id].find(key => typeof key === 'string' && key.trim())
    const options: string[] = Array.isArray(question.options)
      ? question.options.filter((option: unknown) => typeof option === 'string' && option.trim()) : []
    return [{ id, title: question.title, options, ...(legacyId && legacyId !== id && { legacyId }) }]
  })
  if (!codexAsyncQuestions.length) return { text }
  const intro = questionIntro(rawText, codexAsyncQuestions)
  return { text, codexAsyncQuestions, ...(intro === undefined ? {} : { codexQuestionIntro: intro }) }
}

export function encodeCodexQuestionReplies(entries: { id: string; title: string; answer: string }[]): string {
  const answers = entries.map(({ id, title, answer }) => ({ questionItemId: id, question: title, answer }))
  return [replyStart, JSON.stringify(answers), replyEnd].join('\n')
}

/** Native Codex stores completed questions as a user message, including in old history caches. */
export function codexQuestionReplies(sessionId: string | undefined, text: string): QuestionReply[] | undefined {
  if (!sessionId?.startsWith('codex:')) return
  return parseReplies(text)?.map(({ question, answer }) => ({ question, answer }))
}

export function codexQuestionHistory(messages: readonly ChatMessage[]) {
  const answered = new Set<string>()
  const legacyAnswers = new Map<string, string>()
  const legacyQuestions = new Map<string, string | null>()
  for (const message of messages) {
    for (const question of message.role === 'assistant' ? message.codexAsyncQuestions ?? [] : []) {
      if (!question.legacyId) continue
      const key = JSON.stringify([question.legacyId, question.title])
      const earlier = legacyQuestions.get(key)
      legacyQuestions.set(key, earlier === undefined || earlier === question.id ? question.id : null)
    }
    if (message.role !== 'user' || message.id?.startsWith('local-user-')) continue
    for (const reply of parseReplies(message.text) ?? []) {
      // An old answer may only be reused on a uniquely matching earlier question.
      const legacy = legacyQuestions.get(JSON.stringify([reply.questionItemId, reply.question]))
      if (legacy) legacyAnswers.set(legacy, reply.answer)
      else if (legacy === undefined && reply.questionItemId.startsWith('["request_user_input_async",')) answered.add(reply.questionItemId)
    }
  }
  return { answered, legacyAnswers }
}
