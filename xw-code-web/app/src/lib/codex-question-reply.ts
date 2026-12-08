import type { ChatMessage } from './types.js'
import { codexAgentMessageText } from '@dsh-remote/client-core'
import { parse, postprocess, preprocess } from 'micromark'

interface QuestionReply {
  question: string
  answer: string
}

const start = '<send_user_message_question_reply>'
const end = '</send_user_message_question_reply>'

const nonemptyId = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined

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
    const id = nonemptyId(question.questionItemId) ?? nonemptyId(question.id)
      ?? (nonemptyId(itemId) ? JSON.stringify(['request_user_input_async', itemId, index]) : undefined)
    if (!id) return []
    const options: string[] = Array.isArray(question.options)
      ? question.options.filter((option: unknown) => typeof option === 'string' && option.trim()) : []
    return [{ id, title: question.title, options }]
  })
  if (!codexAsyncQuestions.length) return { text }
  const intro = questionIntro(rawText, codexAsyncQuestions)
  return { text, codexAsyncQuestions, ...(intro === undefined ? {} : { codexQuestionIntro: intro }) }
}

export function encodeCodexQuestionReplies(entries: { id: string; title: string; answer: string }[]): string {
  const answers = entries.map(({ id, title, answer }) => ({ questionItemId: id, question: title, answer }))
  return [start, JSON.stringify(answers), end].join('\n')
}

function parseReplies(text: string): (QuestionReply & { questionItemId: string })[] | undefined {
  let envelope = text.trim()
  if (envelope.startsWith('# Context from my IDE setup:\n')) {
    const delimiter = '\n## My request for Codex:\n'
    const prefixEnd = envelope.lastIndexOf(delimiter)
    if (prefixEnd === -1) return
    envelope = envelope.slice(prefixEnd + delimiter.length).trim()
  }
  if (!envelope.startsWith(start) || !envelope.endsWith(end)) return
  try {
    const value: unknown = JSON.parse(envelope.slice(start.length, -end.length))
    const items = Array.isArray(value) ? value : [value]
    if (!items.length) return
    const replies: (QuestionReply & { questionItemId: string })[] = []
    for (const item of items) {
      if (!item || typeof item.questionItemId !== 'string' || !item.questionItemId.trim() || typeof item.question !== 'string' ||
          !item.question.trim() || typeof item.answer !== 'string') return
      replies.push({ questionItemId: item.questionItemId, question: item.question, answer: item.answer })
    }
    return replies
  } catch {
    // Quoted examples and incomplete envelopes stay visible as the original message.
    return
  }
}

/** Native Codex stores completed questions as a user message, including in old history caches. */
export function codexQuestionReplies(sessionId: string | undefined, text: string): QuestionReply[] | undefined {
  if (!sessionId?.startsWith('codex:')) return
  return parseReplies(text)?.map(({ question, answer }) => ({ question, answer }))
}

export function answeredCodexQuestionIds(messages: readonly ChatMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'user') continue
    for (const reply of parseReplies(message.text) ?? []) ids.add(reply.questionItemId)
  }
  return ids
}
