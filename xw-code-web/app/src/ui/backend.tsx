import type { AgentBackend } from '../lib/types.js'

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
    description: 'Claude Code ACP',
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
