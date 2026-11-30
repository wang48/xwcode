import { parse, postprocess, preprocess } from 'micromark'
import { decodeString } from 'micromark-util-decode-string'

// Native Codex drafts serialize some spaces and punctuation as Markdown
// character references. Keep the plain-text bubble and the original transcript.
export function codexMessageText(text: string): string {
  if (!/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/i.test(text)) return text
  const tokens = postprocess(parse().document().write(preprocess()(text, undefined, true)))
  let result = ''
  let start = 0
  for (const [event, token] of tokens) {
    if (event !== 'enter' || token.type !== 'characterReference') continue
    const from = token.start.offset
    const to = token.end.offset
    result += text.slice(start, from) + decodeString(text.slice(from, to))
    start = to
  }
  return result + text.slice(start)
}
