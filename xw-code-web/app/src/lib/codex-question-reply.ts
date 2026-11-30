interface QuestionReply {
  question: string
  answer: string
}

const start = '<send_user_message_question_reply>'
const end = '</send_user_message_question_reply>'

/** Native Codex stores completed questions as a user message, including in old history caches. */
export function codexQuestionReplies(sessionId: string | undefined, text: string): QuestionReply[] | undefined {
  if (!sessionId?.startsWith('codex:')) return
  const envelope = text.trim()
  if (!envelope.startsWith(start) || !envelope.endsWith(end)) return
  try {
    const value: unknown = JSON.parse(envelope.slice(start.length, -end.length))
    const items = Array.isArray(value) ? value : [value]
    if (!items.length) return
    const replies: QuestionReply[] = []
    for (const item of items) {
      if (!item || typeof item.questionItemId !== 'string' || !item.questionItemId.trim() || typeof item.question !== 'string' ||
          !item.question.trim() || typeof item.answer !== 'string') return
      replies.push({ question: item.question, answer: item.answer })
    }
    return replies
  } catch {
    // Quoted examples and incomplete envelopes stay visible as the original message.
    return
  }
}
