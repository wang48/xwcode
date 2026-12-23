/** DSH records model context as user-role input. Newer Hosts retain its producer. */
export function isDshSystemReminderSource(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('kind' in value)) return false
  if (value.kind === 'skill-catalog' || value.kind === 'time-context' || value.kind === 'runtime-context' || value.kind === 'ptc-mode') return true
  return value.kind === 'plugin' && 'plugin' in value &&
    (value.plugin === 'time-context' || value.plugin === '@deepseek-ai/dsh-system-prompt')
}

const openTag = '<system-reminder>'
const closeTag = '</system-reminder>'
const reminderIntro = /^\s*(?:The following information describes your current session:|A skill is a reusable set of task-specific instructions\.|The available skill catalog changed\. This complete catalog replaces every earlier available-skills list in this session:)/
const clockStart = /^Time sampled while preparing turn \d+, step \d+: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?:\[[\w/+.-]+\])?$/
const clockZone = /^Browser time zone for this request: (?:[\w/+.-]+|mixed \["[\w/+.-]+"(?:,\s*"[\w/+.-]+")*\])\.(?: (?:Interpret otherwise-unqualified dates and times in this zone|Ask the user to clarify otherwise-unqualified dates and times)\.)?$/
const clockElapsed = /^Elapsed since the preceding (?:model-visible message|step context): (?:unavailable|(?:\d+d )?(?:\d+h )?(?:\d+m )?\d+s)\.$/

// Two adjacent frames may share their closing/opening line. Consume that line
// only if the entire run is recognized, so other text on it is preserved.
function lastReminderLine(lines: string[], start: number, truncated: boolean): number | undefined {
  let index = start
  let opening = lines[start]!
  while (opening.startsWith(openTag)) {
    let body = opening.slice(openTag.length)
    if (!reminderIntro.test(body.trim() ? body : lines[index + 1] ?? '')) return
    while (!body.includes(closeTag)) {
      if (++index === lines.length) return truncated ? index - 1 : undefined
      body = lines[index]!
      const nested = body.indexOf(openTag)
      const close = body.indexOf(closeTag)
      if (nested >= 0 && (close < 0 || nested < close)) return
    }
    opening = body.slice(body.indexOf(closeTag) + closeTag.length).trimStart()
    if (!opening) return index
  }
}

/** Legacy history can combine several model-only records with the actual input. */
export function stripDshSystemReminders(text: string, truncated = false): string {
  if (!text.includes(openTag) && !text.includes('Time sampled while preparing turn ')) return text
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let fence = ''
  let removed = false
  let trailingFrame = false
  let lastTextLine = -1
  const kept: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
    if (marker) {
      const run = marker[1]!
      if (!fence) fence = run
      else if (run.startsWith(fence) && !marker[2]!.trim()) fence = ''
    } else if (!fence && line.startsWith(openTag)) {
      const end = lastReminderLine(lines, i, truncated)
      if (end !== undefined) {
        i = end
        removed = trailingFrame = true
        continue
      }
    } else if (!fence && clockStart.test(line.trimEnd()) &&
        clockZone.test(lines[i + 1]?.trimEnd() ?? '') && clockElapsed.test(lines[i + 2]?.trimEnd() ?? '')) {
      i += 2
      removed = true
      trailingFrame = true
      continue
    }
    if (!kept.length && removed && !line.trim()) continue
    kept.push(line)
    if (line.trim()) {
      trailingFrame = false
      lastTextLine = kept.length - 1
    }
  }
  if (!removed) return text
  if (lastTextLine < 0) return ''
  if (trailingFrame) {
    kept.length = lastTextLine + 1
    kept[lastTextLine] = kept[lastTextLine]!.replace(/\r?\n$/, '')
  }
  return kept.join('')
}
