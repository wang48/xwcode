export const replyStart = '<send_user_message_question_reply>'
export const replyEnd = '</send_user_message_question_reply>'

interface NativeQuestionReply {
  questionItemId: string
  question: string
  answer: string
}

export function replyPreview(replies: NativeQuestionReply[]): string {
  return replies.map(({ question, answer }) => question + '\n' + answer).join('\n')
}

export function parseReplies(text: string): NativeQuestionReply[] | undefined {
  let envelope = text.trim()
  if (envelope.startsWith('# Context from my IDE setup:\n')) {
    const delimiter = '\n## My request for Codex:\n'
    const prefixEnd = envelope.lastIndexOf(delimiter)
    if (prefixEnd === -1) return
    envelope = envelope.slice(prefixEnd + delimiter.length).trim()
  }
  if (!envelope.startsWith(replyStart) || !envelope.endsWith(replyEnd)) return
  try {
    const value: unknown = JSON.parse(envelope.slice(replyStart.length, -replyEnd.length))
    const items = Array.isArray(value) ? value : [value]
    if (!items.length) return
    const replies: NativeQuestionReply[] = []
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
