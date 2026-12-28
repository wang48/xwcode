import type { AgentBackend } from '../lib/types.js'
import type { ClaudeMode } from '../lib/host-runtime-capabilities.js'

export interface BackendMeta {
  label: string
  short: string
  description: string
}

/** Display metadata for every agent surface the Host can expose. */
export const BACKEND_META: Record<AgentBackend, BackendMeta> = {
  harness: {
    label: 'DSH',
    short: 'DSH',
    description: '原生 Harness 会话',
  },
  codex: {
    label: 'Codex',
    short: 'Codex',
    description: 'OpenAI Codex App Server',
  },
  claude: {
    label: 'Claude',
    short: 'Claude',
    description: 'Claude Code',
  },
  cursor: {
    label: 'Cursor',
    short: 'Cursor',
    description: 'Cursor ACP',
  },
  opencode: {
    label: 'OpenCode',
    short: 'OpenCode',
    description: 'OpenCode ACP',
  },
  pi: {
    label: 'Pi',
    short: 'Pi',
    description: 'Pi ACP',
  },
  antigravity: {
    label: 'Antigravity',
    short: 'Antigravity',
    description: 'Antigravity ACP',
  },
  hermes: {
    label: 'Hermes',
    short: 'Hermes',
    description: 'Hermes ACP',
  },
}

export const BACKEND_ORDER: AgentBackend[] = [
  'harness',
  'codex',
  'claude',
  'cursor',
  'opencode',
  'pi',
  'antigravity',
  'hermes',
]

export function backendOf(item: { backend?: AgentBackend } | undefined): AgentBackend {
  return item?.backend ?? 'harness'
}

export function backendLabel(backend: AgentBackend): string {
  return (BACKEND_META[backend] ?? BACKEND_META.harness).label
}

export function isHarnessBackend(backend: AgentBackend): boolean {
  return backend === 'harness'
}

export function claudeModeHint(mode: ClaudeMode) {
  switch (mode) {
    case 'unavailable': return '请在主机的「设置 → 我的电脑 → Claude 桌面端」中点「启用」。'
    case 'desktop-read-only': return '当前只能查看。请在原电脑的 XW Code「设置 → 我的电脑」中停用并重新启用「Claude 桌面端」，确认显示「可文字续聊」。若仍为「仅查看」，请更新 Claude Code CLI 并登录后重试。'
    case 'desktop-text': return '仅可向已有的桌面端会话发送文字。新建会话、切换模型和使用工具需要 ACP 适配器。'
    case 'read-only': return '此主机尚未启用 Claude 输入。请检查主机上的 Claude CLI 登录、ACP 适配器和 Host 版本。'
    case 'acp': return undefined
  }
}

export function ClaudeDesktopBadge() {
  return <span className="backend-badge backend-badge-muted" title="Claude Desktop · Code">桌面端</span>
}

export function BackendBadge({
  backend,
  muted = false,
}: {
  backend: AgentBackend
  muted?: boolean
}) {
  const meta = BACKEND_META[backend] ?? BACKEND_META.harness
  return (
    <span
      className={muted ? 'backend-badge backend-badge-muted' : 'backend-badge'}
      data-backend={backend}
      data-testid="backend-badge"
      title={meta.description}
    >
      <span className="backend-badge-dot" aria-hidden="true" />
      {meta.short}
    </span>
  )
}
