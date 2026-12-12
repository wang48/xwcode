/** Highlight text without interpreting user input as markup or a pattern. */
export function SessionMatch({ text, query }: { text: string; query: string }) {
  if (!query) return text
  const start = text.toLowerCase().indexOf(query.toLowerCase())
  if (start < 0) return text
  const end = start + query.length
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>
}
