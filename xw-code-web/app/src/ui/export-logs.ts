import type { ChatMessage, RemoteHostInfo, SessionInfo, WorkspaceInfo } from '../lib/types.js'

export interface SessionExportInput {
  session: SessionInfo
  host: RemoteHostInfo | undefined
  workspace: WorkspaceInfo | undefined
  messages: ChatMessage[]
}

function fence(text: string): string {
  return `\`\`\`\n${text.replace(/```/g, '` ` `')}\n\`\`\``
}

/** Client-side Markdown export of the current session (download logs). */
export function buildSessionMarkdown({ session, host, workspace, messages }: SessionExportInput): string {
  const lines: string[] = [
    `# ${session.title}`,
    '',
    `- 导出时间：${new Date().toLocaleString()}`,
    `- 会话 ID：${session.sessionId}`,
    `- 主机：${host?.name ?? '未知主机'}${host !== undefined ? `（${host.platform}）` : ''}`,
    `- 工作区：${workspace?.title ?? '未关联'}${workspace !== undefined ? `（${workspace.path}）` : ''}`,
    // This is a catalog association, not the origin of any individual message.
    ...(session.backend === 'claude' && session.claudeDesktop === true ? ['- 桌面关联：Claude Desktop · Code'] : []),
    '',
  ]

  for (const message of messages) {
    if (message.role === 'user') {
      lines.push('## 用户', '', message.text, '')
      continue
    }

    if (message.role === 'assistant') {
      lines.push('## 助手', '')
      if (message.reasoning !== undefined && message.reasoning.trim() !== '') {
        lines.push('### 思考', '', message.reasoning, '')
      }
      if (message.text.trim() !== '') lines.push(message.text, '')
      continue
    }

    if (message.role === 'tool') {
      lines.push(
        `### 工具 · ${message.toolKind ?? 'tool'}（${message.toolState ?? 'completed'}）`,
        '',
        message.text,
        '',
      )
      if (message.toolDetail !== undefined) lines.push(message.toolDetail, '')
      if (message.toolCard !== undefined) lines.push(message.toolCard, '')
      if (message.toolInput !== undefined) lines.push('**输入**', '', fence(message.toolInput), '')
      if (message.toolOutput !== undefined) lines.push('**输出**', '', fence(message.toolOutput), '')
      if (message.toolError !== undefined) lines.push('**错误**', '', fence(message.toolError), '')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}

function safeFilename(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return cleaned === '' ? 'session' : cleaned
}

/** Trigger a browser download for the generated Markdown. */
export function downloadMarkdown(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${safeFilename(filename)}.md`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000)
}
