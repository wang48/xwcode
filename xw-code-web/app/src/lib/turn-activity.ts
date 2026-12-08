import type { ChatMessage } from './types.js'

export type ActivityKind = 'reasoning' | 'read' | 'command' | 'edit' | 'team' | 'message'
  | 'wait' | 'agent' | 'agent-activity' | 'tool' | 'compaction' | 'search' | 'image' | 'plan'

export type ProgressKind = ActivityKind | 'answering' | 'commentary'

interface ToolMapping {
  match: RegExp
  kind: ActivityKind
  verb: string
}

const TOOL_MAPPINGS: ToolMapping[] = [
  { match: /^contextcompaction$/, kind: 'compaction', verb: '压缩上下文' },
  { match: /^websearch$|^web_search$/, kind: 'search', verb: '搜索网页' },
  { match: /^imageview$/, kind: 'image', verb: '查看图像' },
  { match: /^imagegeneration$/, kind: 'image', verb: '生成图像' },
  { match: /^subagentactivity$|^collabagenttoolcall$/, kind: 'agent-activity', verb: '与子智能体协作' },
  { match: /team_task_create/, kind: 'team', verb: '创建团队任务' },
  { match: /send_message/, kind: 'message', verb: '发送消息' },
  { match: /wait_agent/, kind: 'wait', verb: '等待子智能体' },
  { match: /spawn_teammate|spawn_agent/, kind: 'agent', verb: '创建子智能体' },
  { match: /list_agents/, kind: 'agent', verb: '列出智能体' },
  { match: /team_task_list/, kind: 'team', verb: '查看任务列表' },
  { match: /read|cat|view|open/, kind: 'read', verb: '读取文件' },
  { match: /edit|write|patch|apply|modify|filechange/, kind: 'edit', verb: '编辑文件' },
  { match: /bash|shell|command|exec|run|terminal/, kind: 'command', verb: '运行命令' },
]

export function classifyTool(message: ChatMessage): { kind: ActivityKind; verb: string } {
  const kind = message.toolKind?.toLowerCase() ?? ''
  // Older hosts use the tool name as their label. Never classify paths,
  // commands or output embedded in descriptions by substring.
  const name = message.text.trim().toLowerCase()
  const match = TOOL_MAPPINGS.find(mapping => mapping.match.test(kind))
    ?? (/^[\w-]+$/.test(name) && TOOL_MAPPINGS.find(mapping => mapping.match.test(name)))
  return match || { kind: 'tool', verb: '调用工具' }
}

/** Some tools run in parallel. A newer sibling can finish while another is still active. */
export function currentTurnActivity(messages: ChatMessage[], streamingId?: string): { kind: ProgressKind; label: string } | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.turnCompletedAt !== undefined || message.role === 'user') break
    if (message.role === 'tool' && message.toolState === 'running') {
      const { kind, verb } = classifyTool(message)
      return { kind, label: '正在' + verb }
    }
    if (message.role !== 'assistant' || message.completedAt !== undefined) continue
    const live = message.activityState === 'running'
      || (message.activityState === undefined && message.id === streamingId)
    if (!live) continue
    if (message.activityKind === 'plan') return { kind: 'plan', label: '正在更新计划' }
    if (message.activityKind === 'reasoning') return { kind: 'reasoning', label: '正在思考' }
    if (message.text.trim()) return message.assistantPhase === 'commentary'
      ? { kind: 'commentary', label: '正在更新进展' } : { kind: 'answering', label: '正在生成回复' }
    if (message.reasoning?.trim()) return { kind: 'reasoning', label: '正在思考' }
  }
  return undefined
}
