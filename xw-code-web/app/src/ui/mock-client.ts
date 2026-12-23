import type {
  AccountInfo,
  AgentBackend,
  AgentBackendStatus,
  ChatEvent,
  ChatMessage,
  CodexWriteControlResult,
  CommandResult,
  ConnectionState,
  CreateSessionOptions,
  ContextBreakdown,
  HostFileRead,
  LoginInput,
  ModelGroup,
  ModelSelection,
  PermissionPreset,
  PromptImage,
  ReadFileOptions,
  RemoteClient,
  RemoteHostInfo,
  RemoteUsage,
  SessionInfo,
  SessionModels,
  HistoryStats,
  ToolState,
  WorkspaceEntry,
  WorkspaceInfo,
} from '../lib/types.js'
import { SessionPreferences } from '../lib/session-preferences.js'
import { resolveCreateBackend, sessionBackendFromId } from '../lib/agent-backends.js'

/**
 * In-browser demo transport used by `?mock=1`.
 *
 * Implements the frozen `RemoteClient` contract, including the multi-host
 * catalog, sessions/models/permission methods. Two hosts are online with their
 * own workspaces/sessions so the UI can exercise chip-based host switching.
 */

const ACCOUNT_KEY = 'dsh.mock.account'
const REPLY_DELAY_MS = 70

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Rich markdown used by the subagent-settled notice cards. */
const SUBAGENT_NOTICE_MD = [
  '## 子智能体交付摘要',
  '',
  '已完成 **docs 站点迁移检查**，结果如下：',
  '',
  '- 链接检查：0 个 404',
  '- 构建：通过',
  '- 需要人工确认：2 条旧链接',
  '',
  '```ts',
  'const result = await checkLinks(site)',
  'console.log(result.missing)',
  '```',
  '',
  '| 检查项 | 结果 |',
  '| --- | --- |',
  '| 链接 | 通过 |',
  '| 构建 | 通过 |',
  '| 文档 | 待确认 |',
].join('\n')

const SUBAGENT_NOTICE_MD_2 = [
  '### 样式回归检查',
  '',
  '亮色与暗色主题均已检查：',
  '',
  '- 亮色：通过',
  '- 暗色：通过',
  '',
  '```css',
  '.msg-notice { border-radius: 12px }',
  '```',
].join('\n')

const AGENT_NOTICE_MD = [
  '### 来自 transport-dev 的消息',
  '',
  '已把 `RemoteClient.executeCommand` 的 mock 行为对齐：',
  '',
  '- `/plan`、`/compact` 返回成功文本',
  '- 未知指令返回 error',
  '',
  '```ts',
  'await client.executeCommand(sessionId, "/plan")',
  '```',
].join('\n')

const MOCK_TEXT_FILES: Record<string, string> = {
  'logs/build.log': [
    '$ npm run build',
    'vite v7.3.8 building client environment for production...',
    '✓ 182 modules transformed.',
    'dist/index.html                 1.24 kB │ gzip:  0.68 kB',
    'dist/assets/index-3f8c9d.js   212.64 kB │ gzip: 68.10 kB',
    '✓ built in 2.37s',
    '',
    'All checks passed.',
  ].join('\n'),
  'src/ui/ChatView.tsx': [
    "import { useCallback, useEffect } from 'react'",
    '',
    'export function ChatView({ session, messages }: ChatViewProps) {',
    '  // Renders the transcript with one avatar per assistant turn.',
    '  return <main className="chat-area" />',
    '}',
  ].join('\n'),
  'notes.md': [
    '# 设计备注',
    '',
    '- 本地图片通过 Host file viewer 读取',
    '- 文件链接使用 file chip，不再拼 http 链接',
  ].join('\n'),
}

const MOCK_IMAGE_FILES = [
  'screenshots/activity.png',
  'screenshots/diff.png',
  'docs/diagram.png',
  'sample-web/app/verify-e2e/06-chat.png',
]

const FALLBACK_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg=='

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function bytesBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** Generate a small deterministic PNG so mock previews look like real images. */
function mockPngBase64(path: string): string {
  if (typeof document === 'undefined') return FALLBACK_PNG
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 360
  const context = canvas.getContext('2d')
  if (context === null) return FALLBACK_PNG
  const palette = path.includes('diff')
    ? ['#1d2a55', '#6d84ff']
    : path.includes('diagram')
      ? ['#2b1d4d', '#b78bff']
      : ['#153042', '#3ecf8e']
  const gradient = context.createLinearGradient(0, 0, 640, 360)
  gradient.addColorStop(0, palette[0])
  gradient.addColorStop(1, palette[1])
  context.fillStyle = gradient
  context.fillRect(0, 0, 640, 360)
  context.strokeStyle = 'rgba(255,255,255,0.18)'
  context.lineWidth = 1
  for (let x = 0; x <= 640; x += 40) {
    context.beginPath()
    context.moveTo(x, 0)
    context.lineTo(x, 360)
    context.stroke()
  }
  for (let y = 0; y <= 360; y += 40) {
    context.beginPath()
    context.moveTo(0, y)
    context.lineTo(640, y)
    context.stroke()
  }
  context.fillStyle = 'rgba(255,255,255,0.92)'
  context.font = '600 26px system-ui, sans-serif'
  context.fillText(path.split('/').pop() ?? 'preview', 28, 56)
  context.fillStyle = 'rgba(255,255,255,0.72)'
  context.font = '15px system-ui, sans-serif'
  context.fillText('Mock workspace image · rendered from readFile()', 28, 84)
  context.fillStyle = 'rgba(255,255,255,0.16)'
  context.fillRect(28, 120, 584, 180)
  context.fillStyle = 'rgba(255,255,255,0.82)'
  context.font = '600 44px system-ui, sans-serif'
  context.fillText('XW', 300, 230)
  return canvas.toDataURL('image/png').split(',')[1] ?? FALLBACK_PNG
}

let counter = 0
function uid(prefix: string): string {
  counter += 1
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`
}

function msg(
  id: string,
  role: ChatMessage['role'],
  text: string,
  createdAt: number,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, role, text, createdAt, ...extra }
}

// ------------------------------------------------------------------ hosts ---

function createHosts(): RemoteHostInfo[] {
  const now = Date.now()
  return [
    {
      deviceId: 'host-studio',
      name: 'Mac Studio',
      platform: 'macOS 15.3 · arm64',
      identityKey: 'age1mockstudio0q2f7h9k4m8p3x6c',
      membershipId: 'mem-demo-001',
      online: true,
      lastSeenAt: now - 12_000,
      clientVersion: '0.1.0',
      harnessVersion: '0.9.4',
    },
    {
      deviceId: 'host-office',
      name: 'Office Workstation',
      platform: 'Windows 11 · x64',
      identityKey: 'age1mockoffice8v5n2r6t1w9z4b7',
      membershipId: 'mem-demo-001',
      online: true,
      lastSeenAt: now - 46_000,
      clientVersion: '0.1.0',
      harnessVersion: '0.9.2',
    },
    {
      deviceId: 'host-laptop',
      name: 'MacBook Air',
      platform: 'macOS 14.6 · arm64',
      identityKey: 'age1mocklaptop4c8j2m5p7r3t9w1x',
      membershipId: 'mem-demo-001',
      online: false,
      lastSeenAt: now - 1000 * 60 * 74,
      clientVersion: '0.1.0',
      harnessVersion: '0.9.0',
    },
  ]
}

interface HostCatalog {
  workspaces: WorkspaceInfo[]
  sessions: SessionInfo[]
  histories: Map<string, ChatMessage[]>
  modelGroups: ModelGroup[]
  defaultSelection: ModelSelection
  sessionModels: Map<string, ModelSelection>
  sessionPermissions: Map<string, string>
  sessionGoals?: Map<string, string>
}

const OPENAI_EFFORTS = {
  efforts: [
    { id: 'low', name: '低', description: '更快，更省 token' },
    { id: 'medium', name: '中', description: '平衡速度与质量' },
    { id: 'high', name: '高', description: '更深推理，适合复杂任务' },
  ],
}

function createStudioCatalog(): HostCatalog {
  const now = Date.now()
  const sessions: SessionInfo[] = [
    { sessionId: 'codex:review-1', workspaceId: 'ws-web', title: 'Codex 代码审查（只读样例）', updatedAt: now - 1000 * 60 * 4, running: false, backend: 'codex' },
    { sessionId: 'claude:spec-1', workspaceId: 'ws-web', title: 'Claude 需求梳理（只读样例）', updatedAt: now - 1000 * 60 * 7, running: false, backend: 'claude' },
    { sessionId: 's-1', workspaceId: 'ws-web', title: '移动端聊天页适配', updatedAt: now - 1000 * 60 * 3, running: false },
    { sessionId: 's-2', workspaceId: 'ws-web', title: 'WebSocket 断线重连策略', updatedAt: now - 1000 * 60 * 9, running: true },
    { sessionId: 's-5', workspaceId: 'ws-web', title: '新建会话', updatedAt: now - 1000 * 60 * 2, running: false, blank: true },
    { sessionId: 's-3', workspaceId: 'ws-api', title: 'RPC 权限校验审查', updatedAt: now - 1000 * 60 * 60 * 3, running: false },
    { sessionId: 's-4', workspaceId: 'ws-docs', title: '整理部署文档目录', updatedAt: now - 1000 * 60 * 60 * 26, running: false },
    { sessionId: 's-6', workspaceId: 'ws-web', title: '流式渲染性能排查', updatedAt: now - 1000 * 60 * 60 * 5, running: false },
    { sessionId: 's-7', workspaceId: 'ws-web', title: '检查登录页错误提示', updatedAt: now - 1000 * 60 * 60 * 7, running: false },
    { sessionId: 's-8', workspaceId: 'ws-api', title: '网关限流配置', updatedAt: now - 1000 * 60 * 60 * 9, running: false },
    { sessionId: 's-9', workspaceId: 'ws-api', title: 'gRPC 超时排查', updatedAt: now - 1000 * 60 * 60 * 12, running: false },
    { sessionId: 's-10', workspaceId: 'ws-docs', title: '补充 Host 部署截图', updatedAt: now - 1000 * 60 * 60 * 30, running: false },
    { sessionId: 's-11', workspaceId: 'ws-docs', title: '整理常见问题 FAQ', updatedAt: now - 1000 * 60 * 60 * 34, running: false },
    { sessionId: 's-12', workspaceId: 'ws-web', title: '清理旧版样式变量', updatedAt: now - 1000 * 60 * 60 * 40, running: false },
    { sessionId: 's-13', workspaceId: 'ws-web', title: '补充移动端手势测试', updatedAt: now - 1000 * 60 * 60 * 44, running: false },
    { sessionId: 's-14', workspaceId: 'ws-web', title: '检查主题切换闪烁', updatedAt: now - 1000 * 60 * 60 * 48, running: false },
    { sessionId: 's-15', workspaceId: 'ws-api', title: '拆分 RPC 日志级别', updatedAt: now - 1000 * 60 * 60 * 52, running: false },
    { sessionId: 's-16', workspaceId: 'ws-api', title: '梳理回调重试策略', updatedAt: now - 1000 * 60 * 60 * 56, running: false },
    { sessionId: 's-17', workspaceId: 'ws-docs', title: '补充截图验收清单', updatedAt: now - 1000 * 60 * 60 * 60, running: false },
    { sessionId: 's-18', workspaceId: 'ws-docs', title: '校对快速开始文档', updatedAt: now - 1000 * 60 * 60 * 64, running: false },
    { sessionId: 's-19', workspaceId: 'ws-web', title: '修复骨架屏高度跳动', updatedAt: now - 1000 * 60 * 60 * 68, running: false },
    { sessionId: 's-20', workspaceId: 'ws-api', title: '缓存主机元数据', updatedAt: now - 1000 * 60 * 60 * 72, running: false },
  ]

  const workspaces: WorkspaceInfo[] = [
    { workspaceId: 'ws-web', title: 'sample-web', path: 'C:\\Demo\\sample-web', sessionIds: ['s-1', 's-2', 's-5', 's-6', 's-7', 's-12', 's-13', 's-14', 's-19', 'codex:review-1', 'claude:spec-1'] },
    { workspaceId: 'ws-api', title: 'api-gateway', path: 'C:\\Demo\\api-gateway', sessionIds: ['s-3', 's-8', 's-9', 's-15', 's-16', 's-20'] },
    { workspaceId: 'ws-docs', title: 'docs', path: 'C:\\Demo\\docs', sessionIds: ['s-4', 's-10', 's-11', 's-17', 's-18'] },
  ]

  const mobileReasoning = [
    '用户想要移动端聊天页的适配要点，以及输入框自增高的示例。',
    '',
    '先拆成视口、输入区、滚动三块，每块给一个可以落地的做法：',
    '1. viewport-fit=cover + env(safe-area-inset-*)，解决刘海和底部手势区。',
    '2. composer 固定在底部，高度用 dvh，避免移动浏览器地址栏导致抖动。',
    '3. 消息区独立滚动，只在用户停留在底部时自动贴底。',
    '',
    '示例代码保持短小，手机上一屏能看全；最后再补一句滚动边界判断。',
  ].join('\n')

  const reconnectReasoning = [
    '问题可以拆成两段：首次连接失败，以及已经连接后掉线。',
    '先确认 WS 的错误码语义：401/403 不应该重试，其它网络错误才退避。',
    '退避采用指数增长 + 抖动，设置 15s 上限，避免雪崩。',
    '最后用日志验证最后一次握手被拒绝的原因的是 Origin 配置。',
  ].join('\n')

  const histories = new Map<string, ChatMessage[]>()
  histories.set('codex:review-1', [
    msg('codex-u1', 'user', '审查一下这次 UI 重构的 diff，重点看可访问性和状态管理。', now - 1000 * 60 * 18),
    msg(
      'codex-a1',
      'assistant',
      [
        '已读取本次 diff，发现 3 个可改进点：',
        '',
        '- 焦点管理：popover 关闭后应把焦点还给触发按钮。',
        '- 状态竞态：切换会话时要取消旧的 `contextBreakdown` 请求。',
        '- 可访问性：后端 badge 需要 `aria-label`，不要只依赖颜色。',
      ].join('\n'),
      now - 1000 * 60 * 17,
    ),
  ])
  histories.set('claude:spec-1', [
    msg('claude-u1', 'user', '把多后端 Agent 的交互写成一页 PRD，标出 Beta 边界。', now - 1000 * 60 * 24),
    msg(
      'claude-a1',
      'assistant',
      [
        '## 多后端 Agent · Beta',
        '',
        '1. 统一入口展示 Host 能力矩阵。',
        '2. 非 Harness 会话先只读历史，禁用 Harness-only 控件。',
        '3. 发送能力以 Host 暴露为准，未就绪时明确禁用并给出原因。',
        '',
        '> 本版不包含安装/升级流程。',
      ].join('\n'),
      now - 1000 * 60 * 23,
    ),
  ])

  // One rich turn: thinking + read + command + edit + team task + message +
  // wait + a failed command + visible answer. Total duration is 6 分 34 秒.
  const turnStart = now - 1000 * 60 * 10
  const at = (seconds: number): number => turnStart + seconds * 1000
  const turnEnd = at(394)

  histories.set('s-1', [
    msg('s1-u1', 'user', '帮我梳理一下移动端聊天页的适配要点，用要点说明；最后给我一个输入框自增高的示例。', turnStart - 45_000),
    msg(
      's1-a1',
      'assistant',
      [
        '移动端优先要处理三件事：',
        '',
        '- **视口**：`viewport-fit=cover` 让内容延伸到安全区，再用 `env(safe-area-inset-*)` 补回内边距。',
        '- **输入区**：composer 固定在底部，键盘弹出时保持可见，高度用 `dvh` 而不是 `vh`。',
        '- **滚动**：消息区独立滚动；新消息贴近底部，但用户主动上翻时不打断。',
        '',
        '下面这段是输入框高度自适应的写法：',
        '',
        '```ts',
        "const el = document.querySelector('textarea')",
        'if (el) {',
        "  el.style.height = 'auto'",
        '  el.style.height = `${Math.min(el.scrollHeight, 200)}px`',
        '}',
        '```',
      ].join('\n'),
      at(0),
      {
        reasoning: mobileReasoning,
        completedAt: at(0) + 22_000,
        turn: 1,
        step: 1,
        usage: {
          inputTokens: 1_100_000,
          cacheReadTokens: 140_000_000,
          outputTokens: 1_000_000,
          totalTokens: 142_100_000,
        },
      },
    ),
    msg('s1-t-read', 'tool', '读取 src/ui/ChatView.tsx', at(38), {
      toolKind: 'read_file',
      toolState: 'completed',
      toolDetail: 'src/ui/ChatView.tsx',
      toolCard: '已读取 ChatView.tsx（312 行），定位到消息渲染入口。',
      toolInput: JSON.stringify({ file_path: 'src/ui/ChatView.tsx' }, null, 2),
      toolOutput: [
        'export function ChatView({ session, messages, ... }: ChatViewProps) {',
        '  const scrollRef = useRef<HTMLDivElement>(null)',
        '  // …',
        '}',
      ].join('\n'),
    }),
    msg('s1-t-search', 'tool', '搜索 DSH 风格参考', at(70), {
      toolKind: 'web_search',
      toolState: 'completed',
      toolDetail: '找到 3 条 DSH 桌面端参考',
      toolCard: '搜索 DSH 官方文档中关于 turn 活动展示的说明。',
      toolInput: JSON.stringify({ query: 'DSH turn activity timeline' }, null, 2),
      toolOutput: ['1. DSH 桌面端活动时间线', '2. 工具调用卡片规范', '3. 会话状态行设计'].join('\n'),
    }),
    msg('s1-t1', 'tool', 'npm run check', at(96), {
      toolKind: 'bash',
      toolState: 'completed',
      toolDetail: '类型检查通过 · 8.2s',
      toolCard: '对 sample-web/app 执行 TypeScript 类型检查，0 个错误。',
      toolInput: 'npm run check -- --pretty false',
      toolOutput: [
        '> xw-code-web@0.1.0 check',
        '> tsc --noEmit',
        '',
        '✓ 0 errors, 0 warnings · 8.2s',
      ].join('\n'),
    }),
    msg('s1-t-edit', 'tool', '编辑 src/ui/ChatView.tsx', at(158), {
      toolKind: 'edit_file',
      toolState: 'completed',
      toolDetail: 'src/ui/ChatView.tsx',
      toolCard: '在 ChatView 中新增按 turn 分组的渲染逻辑。',
      toolInput: JSON.stringify(
        {
          file_path: 'src/ui/ChatView.tsx',
          patch: '@@ -140,7 +140,9 @@\n- {messages.map(...)}\n+ {displayGroups.map(...)}',
        },
        null,
        2,
      ),
      toolOutput: '已应用 1 处修改（+12 −3）。\n\n预览：screenshots/activity.png\n差异截图：screenshots/diff.png',
    }),
    msg('s1-t-team', 'tool', '创建团队任务', at(214), {
      toolKind: 'team_task_create',
      toolState: 'completed',
      toolDetail: '把移动端 turn 摘要拆成 3 个子任务',
      toolCard: '已创建团队任务并分配给子智能体。',
      toolInput: JSON.stringify(
        {
          title: '移动端 turn 摘要',
          tasks: ['实现状态行', '实现活动折叠列表', '补截图与自检'],
        },
        null,
        2,
      ),
      toolOutput: '已创建 task-42 / task-43 / task-44',
    }),
    msg('s1-t-msg', 'tool', '发送消息', at(258), {
      toolKind: 'send_message',
      toolState: 'completed',
      toolDetail: '向 transport-dev 同步 tool 字段变更',
      toolOutput: '已发送 1 条消息。',
    }),
    msg('s1-t-wait', 'tool', '等待子智能体', at(306), {
      toolKind: 'wait_agent',
      toolState: 'completed',
      toolDetail: '等待 2 个子任务完成',
      toolOutput: '2 个子任务已完成。',
    }),
    msg('s1-t2', 'tool', 'npm run build', at(348), {
      toolKind: 'bash',
      toolState: 'failed',
      toolDetail: 'TypeScript 类型错误 · 2 处',
      toolCard: '构建失败：src/ui/Composer.tsx 有 2 个类型错误，需要先修复再重试。',
      toolInput: 'npm run build -- --mode production',
      toolOutput: [
        'vite v7.3.8 building client environment for production...',
        'transforming...',
        "src/ui/Composer.tsx:118:14 - error TS2322: Type 'string' is not assignable to type 'ModelSelection'.",
        "src/ui/Composer.tsx:142:9 - error TS2345: Argument of type 'undefined' is not assignable to parameter of type 'string'.",
      ].join('\n'),
      toolError: 'Build failed with 2 errors. 错误在 src/ui/Composer.tsx，修复后重新执行 npm run build。',
    }),
    msg(
      's1-a2',
      'assistant',
      [
        '补充一点：移动端抽屉侧栏建议用 `transform` 做过渡，避免触发重排；遮罩层只做 `opacity` 动画即可。',
        '',
        '需要的话，我可以接着把自动滚动的边界判断补上。',
        '',
        '![活动列表截图](screenshots/activity.png)',
        '',
        '参考文件：[构建日志](logs/build.log)、[ChatView.tsx](src/ui/ChatView.tsx)。',
        '',
        '缺失示例：![缺失图片](missing/not-found.png)',
        '',
        '图片路径示例：`screenshots/diff.png` 与 `C:\\Demo\\sample-web\\docs\\diagram.png`。',
        '',
        '缺失参考：`missing/gallery-not-found.png`',
        '',
        '真实 E2E 路径：`app/verify-e2e/06-chat.png`',
        '',
        '刷新 http://localhost:8080（Ctrl+Shift+R）即可点击查看。历史轮次默认折叠，**展开对应回复**就能看到底部操作栏。',
      ].join('\n'),
      turnEnd,
      {
        reasoning: '抽屉用 transform 性能更好；遮罩层只做 opacity，不参与布局。回答保持简短。',
        completedAt: turnEnd - 1_500,
        turn: 1,
        step: 8,
        usage: {
          inputTokens: 1_300_000,
          cacheReadTokens: 143_600_000,
          outputTokens: 1_200_000,
          totalTokens: 146_100_000,
        },
      },
    ),
    msg('s1-notice1', 'notice', SUBAGENT_NOTICE_MD, turnEnd + 1200, {
      noticeKind: 'subagent-settled',
      noticeSummary: '文档站迁移检查完成',
      senderId: 'a1b2c3d4-7f3a-4c2e-9b10',
    }),
    msg('s1-notice2', 'notice', SUBAGENT_NOTICE_MD_2, turnEnd + 3000, {
      noticeKind: 'subagent-settled',
      noticeSummary: '样式回归检查完成',
      senderId: 'f9e8d7c6-1234-4abc-8def',
    }),
    msg('s1-notice3', 'notice', AGENT_NOTICE_MD, turnEnd + 5000, {
      noticeKind: 'agent-message',
      noticeSummary: 'Team message from transport-dev:',
      senderId: 'transport-dev',
    }),
  ])

  histories.set('s-2', [
    msg('s2-u1', 'user', 'WebSocket 断线重连要怎么设计退避策略？顺便看一下现在的连接日志。', now - 1000 * 60 * 12),
    msg(
      's2-a1',
      'assistant',
      [
        '建议用**指数退避 + 抖动**，并且区分「首次连接」和「已连接后掉线」两种情况：',
        '',
        '- 首次连接：立即重试 3 次，间隔 `300ms / 800ms / 2s`。',
        '- 掉线重连：从 `500ms` 起步，指数增长到 `15s` 封顶，并加入 `±20%` 抖动。',
        '- 收到 `401` 或 `403`：停止重连，回到登录页。',
        '',
        '```ts',
        'const delay = Math.min(15_000, 500 * 2 ** attempt)',
        'const jitter = delay * (0.8 + Math.random() * 0.4)',
        'setTimeout(reconnect, jitter)',
        '```',
      ].join('\n'),
      now - 1000 * 60 * 12 + 6000,
      { reasoning: reconnectReasoning },
    ),
    msg('s2-t1', 'tool', 'websocket connect', now - 1000 * 60 * 9, {
      toolKind: 'ws',
      toolState: 'failed',
      toolDetail: 'ECONNREFUSED · 127.0.0.1:18080',
      toolCard: '尝试连接 Host 的 WebSocket 通道，握手阶段被拒绝。',
      toolInput: JSON.stringify({ url: 'ws://127.0.0.1:18080/ws', origin: 'http://localhost:8080' }, null, 2),
      toolError: 'ECONNREFUSED 127.0.0.1:18080 — 请确认 Host 端 DSH_SERVER_PUBLIC_URL 与代理的 Origin 一致。',
    }),
    msg('s2-a2', 'assistant', '日志里最后一次握手被拒绝，先确认 Host 端的 `DSH_SERVER_PUBLIC_URL` 和代理的 `Origin` 是否一致，再验证重连。', now - 1000 * 60 * 9 + 1500),
  ])

  histories.set('s-3', [
    msg('s3-u1', 'user', '审查一下 RPC 的权限校验，重点看 hostId 是否可能被伪造。', now - 1000 * 60 * 60 * 3.2),
    msg(
      's3-a1',
      'assistant',
      [
        '结论：**hostId 不能只作为请求参数信任**，必须和当前账号的 membership 做绑定校验。',
        '',
        '- 服务端从认证上下文取 `accountId`，再查 `hostId -> membershipId` 的归属。',
        '- 对 `hostId` 做格式校验，避免拼进 SQL / 路径。',
        '- 关键操作建议附带 Host 侧签名，`identityKey` 只用于验签。',
      ].join('\n'),
      now - 1000 * 60 * 60 * 3.2 + 7000,
    ),
  ])

  histories.set('s-4', [
    msg('s4-u1', 'user', '整理一下部署文档的目录结构，别超过五个一级标题。', now - 1000 * 60 * 60 * 26.2),
    msg(
      's4-a1',
      'assistant',
      [
        '按「准备 → 部署 → 验证 → 排障」的顺序组织：',
        '',
        '- `01-prerequisites.md`：系统依赖与端口占用。',
        '- `02-deploy.md`：Docker 与二进制两种方式。',
        '- `03-verify.md`：健康检查与握手验证。',
        '- `04-troubleshooting.md`：Origin、证书、反向代理。',
      ].join('\n'),
      now - 1000 * 60 * 60 * 26.2 + 5000,
    ),
  ])

  histories.set('s-6', [
    msg('s6-u1', 'user', '流式渲染时消息列表一直重排，有没有更稳的更新方式？', now - 1000 * 60 * 60 * 5.2),
    msg(
      's6-a1',
      'assistant',
      [
        '先确认更新粒度：如果每条 delta 都替换整棵消息列表，React 会重新 reconcile 所有兄弟节点。',
        '',
        '**建议**：',
        '',
        '- 把流式文本单独存在一个 ref/局部组件里，按帧合并（如 16ms）后再提交。',
        '- 消息列表用稳定 `key`（消息 id），避免使用数组 index。',
        '- 只让最后一条 assistant 消息订阅流，其余消息保持 memo。',
      ].join('\n'),
      now - 1000 * 60 * 60 * 5.2 + 6000,
    ),
  ])

  histories.set('s-5', [])

  return {
    workspaces,
    sessions,
    histories,
    modelGroups: [
      {
        id: 'openai',
        name: 'OpenAI',
        models: [
          { id: 'gpt-5.2', name: 'GPT-5.2', description: '通用编码与推理', reasoning: OPENAI_EFFORTS },
          { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', description: '面向代码代理优化', reasoning: OPENAI_EFFORTS },
          { id: 'gpt-5.1', name: 'GPT-5.1', description: '更快的日常选择' },
        ],
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        models: [
          { id: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5', description: '均衡的编程模型' },
          { id: 'claude-opus-4.1', name: 'Claude Opus 4.1', description: '更强的复杂推理' },
        ],
      },
      {
        id: 'local',
        name: '本地部署',
        models: [{ id: 'deepseek-v3.2', name: 'DeepSeek V3.2', description: 'Host 本地权重' }],
      },
    ],
    defaultSelection: { provider: 'openai', model: 'gpt-5.2', reasoningEffort: 'high' },
    sessionModels: new Map(),
    sessionPermissions: new Map(),
  }
}

function createOfficeCatalog(): HostCatalog {
  const now = Date.now()
  const sessions: SessionInfo[] = [
    { sessionId: 'o-1', workspaceId: 'ws-pay', title: '支付回调幂等改造', updatedAt: now - 1000 * 60 * 18, running: false },
    { sessionId: 'o-2', workspaceId: 'ws-infra', title: 'Docker 镜像瘦身', updatedAt: now - 1000 * 60 * 60 * 2, running: false },
    { sessionId: 'o-3', workspaceId: 'ws-pay', title: '新建会话', updatedAt: now - 1000 * 60 * 7, running: false, blank: true },
    { sessionId: 'o-4', workspaceId: 'ws-infra', title: 'TLS 证书自动续期', updatedAt: now - 1000 * 60 * 60 * 30, running: false },
  ]
  const workspaces: WorkspaceInfo[] = [
    { workspaceId: 'ws-pay', title: 'payment-service', path: 'C:\\Work\\payment-service', sessionIds: ['o-1', 'o-3'] },
    { workspaceId: 'ws-infra', title: 'infra', path: 'C:\\Work\\infra', sessionIds: ['o-2', 'o-4'] },
  ]
  const histories = new Map<string, ChatMessage[]>()

  histories.set('o-1', [
    msg('o1-u1', 'user', '支付回调要做幂等，表结构上怎么设计比较稳？', now - 1000 * 60 * 20),
    msg(
      'o1-a1',
      'assistant',
      [
        '建议用「业务唯一键 + 状态机」两层保证：',
        '',
        '- 落库唯一索引：`(channel, external_order_id)`，重复回调直接命中已有记录。',
        '- 状态机只允许 `PENDING -> PAID` 一次，重复请求返回成功但不再入账。',
        '',
        '```sql',
        'CREATE UNIQUE INDEX uniq_payment_event',
        '  ON payment_event (channel, external_order_id);',
        '```',
      ].join('\n'),
      now - 1000 * 60 * 20 + 5000,
      {
        reasoning: [
          '支付回调幂等的核心是唯一约束 + 状态机，两者缺一不可。',
          '唯一键用 (channel, external_order_id)，状态只允许 PENDING -> PAID 一次。',
          '最后给一个 PostgreSQL 的唯一索引示例。',
        ].join('\n'),
      },
    ),
    msg('o1-t1', 'tool', 'dotnet test', now - 1000 * 60 * 18, {
      toolKind: 'bash',
      toolState: 'completed',
      toolDetail: '通过 128 个测试 · 31.6s',
      toolCard: '运行 payment-service 的单元测试，全部通过。',
      toolInput: 'dotnet test tests/Payment.Tests/Payment.Tests.csproj',
      toolOutput: 'Passed! - Failed: 0, Passed: 128, Skipped: 0, Total: 128, Duration: 31.6s',
    }),
  ])

  histories.set('o-2', [
    msg('o2-u1', 'user', '帮忙看看这个 Docker 镜像为什么 1.2GB。', now - 1000 * 60 * 60 * 2.4),
    msg('o2-a1', 'assistant', '先用 `docker history` 找出最大的几层，再把 builder 阶段和运行阶段拆成多阶段构建；注意清理 apt 缓存和调试符号。', now - 1000 * 60 * 60 * 2.4 + 4000),
  ])

  histories.set('o-3', [])
  histories.set('o-4', [
    msg('o4-u1', 'user', 'TLS 证书自动续期用什么方案？', now - 1000 * 60 * 60 * 30.4),
    msg('o4-a1', 'assistant', '如果已经有反向代理，用 `certbot` 的 webroot 模式最省事；续期任务建议拆成独立 systemd timer，并在到期前 30 天执行。', now - 1000 * 60 * 60 * 30.4 + 4200),
  ])

  return {
    workspaces,
    sessions,
    histories,
    modelGroups: [
      {
        id: 'anthropic',
        name: 'Anthropic',
        models: [
          { id: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5', description: '均衡的编程模型' },
          { id: 'claude-opus-4.1', name: 'Claude Opus 4.1', description: '更强的复杂推理' },
        ],
      },
      {
        id: 'openai',
        name: 'OpenAI',
        models: [{ id: 'gpt-5.2', name: 'GPT-5.2', description: '通用编码与推理', reasoning: OPENAI_EFFORTS }],
      },
    ],
    defaultSelection: { provider: 'anthropic', model: 'claude-sonnet-4.5' },
    sessionModels: new Map(),
    sessionPermissions: new Map(),
  }
}

function createEmptyCatalog(): HostCatalog {
  return {
    workspaces: [],
    sessions: [],
    histories: new Map(),
    modelGroups: [],
    defaultSelection: { provider: 'openai', model: 'gpt-5.2' },
    sessionModels: new Map(),
    sessionPermissions: new Map(),
  }
}

// ------------------------------------------------------------------ reply ---

interface ReplyTool {
  text: string
  detail: string
  kind: string
  state: ToolState
  card?: string
  input?: string
  output?: string
  error?: string
}

interface Reply {
  reasoning: string
  markdown: string
  tool?: ReplyTool
}

function buildReply(prompt: string): Reply {
  const excerpt = prompt.length > 26 ? `${prompt.slice(0, 26)}…` : prompt
  const wantsCommand = /构建|build|测试|test|检查|运行|run|命令|部署|deploy/i.test(prompt)
  const tool: ReplyTool | undefined = wantsCommand
    ? {
        text: 'npm run build',
        detail: '构建成功 · 12.4s',
        kind: 'bash',
        state: 'completed',
        card: '在 sample-web/app 中执行生产构建，产物已写入 dist/。',
        input: 'npm run build -- --mode production',
        output: [
          'vite v7.3.8 building client environment for production...',
          '✓ 242 modules transformed.',
          'dist/assets/index.css   38.27 kB',
          'dist/assets/index.js   605.06 kB',
          '✓ built in 1.67s',
        ].join('\n'),
      }
    : undefined

  const reasoning = [
    `用户请求：${excerpt}`,
    '',
    '先确认冻结契约 `RemoteClient` 的边界，再决定 UI 需要改哪里。',
    '计划分四步：1) 数据映射 2) 消息卡片渲染 3) 流式累积 4) 样式与移动端验证。',
    '注意流式 reasoning 先于 text 到达，需要按 kind 分流累积，避免重复或错位。',
  ].join('\n')

  const markdown = [
    `收到，我按「${excerpt}」来拆一下。`,
    '',
    '**处理思路**',
    '',
    '- 先确认冻结契约 `RemoteClient` 的边界，UI 不直接触碰传输细节。',
    '- 用 mock 数据把交互路径跑通，再整体替换为真实客户端。',
    '- 移动端优先验证抽屉、固定输入区与安全区。',
    '',
    '可以先用这段代码把流程串起来：',
    '',
    '```ts',
    'const client = createRemoteClient()',
    'await client.restore()',
    'await client.connect(host)',
    '```',
    '',
    '细节上我参考了 [Vite 构建指南](https://vite.dev/guide/build.html)，后续可以继续补错误重试与离线提示。',
  ].join('\n')

  return { reasoning, markdown, tool }
}

// ----------------------------------------------------------------- client ---

export class MockRemoteClient implements RemoteClient {
  private state: ConnectionState = 'idle'
  private account: AccountInfo | undefined
  private readonly hosts = createHosts()
  private readonly catalogs = new Map<string, HostCatalog>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>[]>()
  private readonly eventHandlers = new Set<(event: ChatEvent) => void>()
  private readonly stateHandlers = new Set<(state: ConnectionState) => void>()
  private connectedHost: RemoteHostInfo | undefined
  private disposed = false

  constructor(shared?: MockRemoteClient) {
    if (shared) {
      this.hosts = shared.hosts
      this.catalogs = shared.catalogs
      this.account = shared.account
      return
    }
    this.catalogs.set('host-studio', createStudioCatalog())
    this.catalogs.set('host-office', createOfficeCatalog())
    this.catalogs.set('host-laptop', createEmptyCatalog())
  }

  // ------------------------------------------------------------ contract ---

  createHostClient() { return new MockRemoteClient(this) }

  getState(): ConnectionState {
    return this.state
  }

  getAccount(): AccountInfo | undefined {
    return this.account
  }

  async restore(): Promise<AccountInfo | undefined> {
    await sleep(160)
    const raw = readStoredAccount()
    if (raw === undefined) {
      this.setState('idle')
      return undefined
    }
    this.account = raw
    this.setState('disconnected')
    return raw
  }

  async login(input: LoginInput): Promise<AccountInfo> {
    await sleep(420)
    const email = input.email.trim()
    const password = input.password

    if (email === '') throw new Error('请输入邮箱地址')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('邮箱格式不正确')
    if (password === '') throw new Error('请输入密码')
    if (password.toLowerCase() === 'wrong') throw new Error('邮箱或密码不正确')

    const account: AccountInfo = {
      account: email,
      displayName: email.split('@')[0],
      serverUrl: normalizeServer(input.serverUrl ?? window.location.origin),
    }
    this.account = account
    writeStoredAccount(account)
    this.setState('disconnected')
    return account
  }

  async logout(): Promise<void> {
    await sleep(180)
    this.clearAllTimers()
    this.connectedHost = undefined
    this.account = undefined
    removeStoredAccount()
    this.setState('idle')
  }

  async listHosts(): Promise<RemoteHostInfo[]> {
    if (this.account === undefined) throw new Error('尚未登录')
    await sleep(320)
    return [...this.hosts]
      .sort((left, right) => Number(right.online) - Number(left.online))
      .map(host => ({ ...host }))
  }

  async connect(host: RemoteHostInfo): Promise<void> {
    if (this.account === undefined) throw new Error('尚未登录')
    const known = this.hosts.find(item => item.deviceId === host.deviceId)
    const target = known ?? host
    if (!target.online) throw new Error(`主机「${target.name}」当前离线`)
    this.setState('connecting')
    await sleep(680)
    if (this.disposed) throw new Error('已断开主机')
    this.connectedHost = target
    this.setState('connected')
  }

  async disconnect(): Promise<void> {
    this.clearAllTimers()
    const catalog = this.connectedHost && this.catalogs.get(this.connectedHost.deviceId)
    this.connectedHost = undefined
    if (catalog) for (const session of catalog.sessions) session.running = false
    await sleep(120)
    this.setState('disconnected')
  }

  async listBackendCatalog(backend: AgentBackend) {
    const catalog = this.requireCatalog()
    const preferences = this.sidebarPreferences()
    await sleep(200)
    return preferences.apply(backend, {
      workspaces: catalog.workspaces.filter(workspace => (workspace.backend ?? 'harness') === backend)
        .map(workspace => ({...workspace, sessionIds:[...workspace.sessionIds]})),
      sessions: catalog.sessions.filter(session => (session.backend ?? 'harness') === backend).map(row => ({...row})),
    })
  }

  async listWorkspaces(): Promise<WorkspaceInfo[]> {
    return (await this.sidebarCatalogs()).flatMap(catalog => catalog.workspaces)
  }

  async listSessions(): Promise<SessionInfo[]> {
    return (await this.sidebarCatalogs()).flatMap(catalog => catalog.sessions)
  }

  private sidebarCatalogs() {
    const catalog = this.requireCatalog()
    const sources = new Set([...catalog.sessions, ...catalog.workspaces].map(item => item.backend ?? 'harness'))
    return Promise.all([...sources].map(backend => this.listBackendCatalog(backend)))
  }

  private sidebarPreferences() {
    if (!this.account || !this.connectedHost) throw new Error('请先连接主机。')
    return new SessionPreferences('mock:' + this.account.serverUrl, this.account.account, this.connectedHost)
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<void> {
    const row = this.requireSession(this.requireCatalog(), sessionId)
    this.sidebarPreferences().setPinned(row.backend ?? sessionBackendFromId(sessionId), sessionId, pinned)
  }

  async setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
    const catalog = this.requireCatalog()
    const row = archived ? this.requireSession(catalog, sessionId) : catalog.sessions.find(item => item.sessionId === sessionId)
    this.sidebarPreferences().setArchived(row?.backend ?? sessionBackendFromId(sessionId), sessionId, archived, row?.title)
  }

  async listArchivedSessions(backend: AgentBackend): Promise<SessionInfo[]> {
    return this.sidebarPreferences().archived(backend)
  }

  async agentBackends(): Promise<AgentBackendStatus[]> {
    const catalog = this.requireCatalog()
    const hasCodex = [...catalog.sessions, ...catalog.workspaces].some(row => row.backend === 'codex')
    await sleep(40)
    return [
      { backend: 'harness', available: true },
      { backend: 'claude', available: true },
      {
        backend: 'codex',
        available: hasCodex,
        ...(!hasCodex && {reason:'Host 未启用 Codex（codex.enabled=false，codex CLI 未就绪）'}),
      },
    ]
  }

  async previewHistory(sessionId: string, signal: AbortSignal): Promise<ChatMessage[]> {
    signal.throwIfAborted()
    return (this.requireCatalog().histories.get(sessionId) ?? []).slice(-16).map(message => ({ ...message }))
  }

  async history(sessionId: string, options?: { limit?: number }): Promise<ChatMessage[]> {
    const catalog = this.requireCatalog()
    await sleep(200)
    const list = catalog.histories.get(sessionId) ?? []
    const limited = options?.limit === undefined ? list : list.slice(-options.limit)
    return limited.map(message => ({ ...message }))
  }

  async createSession(options: CreateSessionOptions = {}): Promise<SessionInfo> {
    const catalog = this.requireCatalog()
    await sleep(420)
    const backend = resolveCreateBackend(options)
    const { workspaceId, cwd } = options
    const candidates = catalog.workspaces.filter(item =>
      workspaceId !== undefined ? item.workspaceId === workspaceId : cwd === undefined || item.path === cwd)
    let workspace = candidates.find(item => (item.backend ?? 'harness') === backend)
    // Older demo catalogs share native workspaces across explicitly linked sessions.
    workspace ??= candidates.find(item => item.backend === undefined && item.sessionIds.some(id =>
      catalog.sessions.some(session => session.sessionId === id && session.backend === backend)))
    if (!workspace && cwd && workspaceId === undefined) {
      workspace = {
        workspaceId: `${backend}:cwd:${encodeURIComponent(cwd)}`, backend,
        title: cwd.split(/[\\/]/u).filter(Boolean).pop() ?? cwd, path: cwd, sessionIds: [],
      }
      catalog.workspaces.push(workspace)
    }
    if (!workspace) throw new Error('当前主机没有匹配的工作区')

    const session: SessionInfo = {
      sessionId: uid(backend === 'harness' ? 's-new' : backend + ':s-new'),
      workspaceId: workspace.workspaceId,
      backend,
      cwd: cwd ?? workspace.path,
      title: '新建会话',
      updatedAt: Date.now(),
      running: false,
      blank: true,
    }
    catalog.sessions.unshift(session)
    workspace.sessionIds.unshift(session.sessionId)
    catalog.histories.set(session.sessionId, [])
    return { ...session }
  }

  async sessionModels(sessionId: string): Promise<SessionModels> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(260)
    const current = catalog.sessionModels.get(sessionId) ?? catalog.defaultSelection
    return {
      current: { ...current },
      permissionPreset: catalog.sessionPermissions.get(sessionId) ?? 'workspace-write',
      permissionOptions: PERMISSION_PRESETS.map(id => ({ id })),
      routable: catalog.modelGroups.length > 0,
      groups: catalog.modelGroups.map(group => ({
        ...group,
        models: group.models.map(model => ({ ...model, reasoning: model.reasoning ? { efforts: model.reasoning.efforts.map(effort => ({ ...effort })) } : undefined })),
      })),
    }
  }

  async selectModel(sessionId: string, selection: ModelSelection): Promise<ModelSelection> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(340)
    const provider = catalog.modelGroups.find(group => group.id === selection.provider)
    const model = provider?.models.find(option => option.id === selection.model)
    if (provider === undefined || model === undefined) {
      throw new Error(`该模型在此主机上不可用：${selection.model}`)
    }
    const next: ModelSelection = {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
    catalog.sessionModels.set(sessionId, next)
    return { ...next }
  }

  async selectPermission(sessionId: string, preset: PermissionPreset): Promise<void> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(300)
    if (!PERMISSION_PRESETS.includes(preset) && !(sessionId.startsWith('codex:') && preset === 'auto-review')) {
      throw new Error(`不支持的权限模式：${preset}`)
    }
    catalog.sessionPermissions.set(sessionId, preset)
    this.emit({ type: 'session/permission', sessionId, preset })
  }

  async openSession(sessionId: string): Promise<void> {
    this.requireCatalog()
    await sleep(120)
    this.openSessionId = sessionId
    if (sessionId.startsWith('codex:')) {
      const turnId = this.writeTurns.get(sessionId)
      this.emit({ type: 'session/writeControl', sessionId, control: { canRelease: Boolean(turnId), turnId } })
    }
  }

  async closeSession(): Promise<void> {
    this.openSessionId = undefined
    await sleep(40)
  }

  async controlCodexSession(sessionId: string, action: 'acquire' | 'release' | 'takeover', expectedTurnId?: string): Promise<CodexWriteControlResult> {
    const session = this.requireSession(this.requireCatalog(), sessionId)
    const turnId = this.writeTurns.get(sessionId)
    if (session.running) {
      if (action === 'release' && turnId && turnId === expectedTurnId) {
        await this.cancel(sessionId)
        return { status: 'released', canRelease: false }
      }
      return { status: 'busy', canRelease: Boolean(turnId), turnId }
    }
    return { status: action === 'release' ? 'released' : 'ready', canRelease: false }
  }

  async prompt(sessionId: string, text: string, images: PromptImage[] = []): Promise<void> {
    const catalog = this.requireCatalog()
    const draft = text.trim()
    if (draft === '' && !images.length) throw new Error('消息不能为空')
    if (this.timers.has(sessionId)) throw new Error('该会话正在生成回复，请先停止')

    const session = this.requireSession(catalog, sessionId)
    if (session.running) throw new Error('该会话正在生成回复，请先停止')

    const userMessage: ChatMessage = {
      id: uid('u'), role: 'user', text: draft, createdAt: Date.now(),
      attachments: images.map(image => ({ name: image.name, uri: `data:${image.mediaType};base64,${image.data}` })),
    }
    catalog.histories.get(sessionId)?.push(userMessage)
    this.emit({ type: 'message/added', sessionId, message: userMessage })

    session.running = true
    session.updatedAt = Date.now()
    this.emit({ type: 'session/updated', sessionId, running: true, updatedAt: session.updatedAt })

    this.timers.set(sessionId, [])
    if (sessionId.startsWith('codex:')) {
      this.writeTurns.set(sessionId, userMessage.id)
      this.emit({ type: 'session/writeControl', sessionId, control: { canRelease: true, turnId: userMessage.id } })
    }

    // A subagent can settle mid-stream: show its notice card without breaking
    // the currently running assistant turn.
    this.later(sessionId, 1600, () => {
      const notice: ChatMessage = {
        id: uid('notice'),
        role: 'notice',
        text: SUBAGENT_NOTICE_MD,
        createdAt: Date.now(),
        noticeKind: 'subagent-settled',
        noticeSummary: '并行子任务完成',
        senderId: '7c6b5a49-3210-4fed-9abc',
      }
      catalog.histories.get(sessionId)?.push(notice)
      this.emit({ type: 'message/added', sessionId, message: { ...notice } })
    })
    const reply = buildReply(draft)

    if (reply.tool !== undefined) {
      const tool = reply.tool
      this.later(sessionId, 260, () => {
        const runningTool: ChatMessage = {
          id: uid('tool'),
          role: 'tool',
          text: tool.text,
          createdAt: Date.now(),
          toolKind: tool.kind,
          toolState: 'running',
          toolDetail: '执行中…',
          toolCard: tool.card,
          toolInput: tool.input,
        }
        catalog.histories.get(sessionId)?.push(runningTool)
        this.emit({ type: 'message/added', sessionId, message: runningTool })
        this.later(sessionId, 520, () => {
          const doneTool: ChatMessage = {
            ...runningTool,
            toolState: tool.state,
            toolDetail: tool.detail,
            toolOutput: tool.output,
            ...(tool.error === undefined ? {} : { toolError: tool.error }),
          }
          const history = catalog.histories.get(sessionId)
          if (history !== undefined) {
            const index = history.findIndex(message => message.id === runningTool.id)
            if (index >= 0) history[index] = doneTool
          }
          this.emit({ type: 'message/updated', sessionId, message: doneTool })
        })
      })
    }

    this.later(sessionId, 80, () => {
      const assistantMessage: ChatMessage = {
        id: uid('a'),
        role: 'assistant',
        text: '',
        reasoning: '',
        createdAt: Date.now(),
      }
      catalog.histories.get(sessionId)?.push(assistantMessage)
      this.emit({ type: 'message/added', sessionId, message: { ...assistantMessage } })

      // Reasoning streams first, then the visible answer — mirroring the Host.
      const reasoningChars = Array.from(reply.reasoning)
      const textChars = Array.from(reply.markdown)
      const reasoningChunk = Math.max(2, Math.ceil(reasoningChars.length / 14))
      const textChunk = Math.max(2, Math.ceil(textChars.length / 28))
      let phase: 'reasoning' | 'text' = 'reasoning'
      let offset = 0

      const tick = (): void => {
        if (phase === 'reasoning') {
          const next = Math.min(reasoningChars.length, offset + reasoningChunk)
          const delta = reasoningChars.slice(offset, next).join('')
          offset = next
          assistantMessage.reasoning = reasoningChars.slice(0, offset).join('')
          this.emit({ type: 'assistant/delta', sessionId, text: delta, kind: 'reasoning' })

          if (offset < reasoningChars.length) {
            this.later(sessionId, REPLY_DELAY_MS, tick)
          } else {
            phase = 'text'
            offset = 0
            this.later(sessionId, 80, tick)
          }
          return
        }

        const next = Math.min(textChars.length, offset + textChunk)
        const delta = textChars.slice(offset, next).join('')
        offset = next
        assistantMessage.text = textChars.slice(0, offset).join('')
        this.emit({ type: 'assistant/delta', sessionId, text: delta, kind: 'text' })

        if (offset < textChars.length) this.later(sessionId, REPLY_DELAY_MS, tick)
        else this.finish(catalog, sessionId, draft)
      }

      tick()
    })
  }

  async listDir(sessionId: string, path = '.'): Promise<WorkspaceEntry[]> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(40)
    const scope = window as unknown as { __mockListDirCalls?: number }
    scope.__mockListDirCalls = (scope.__mockListDirCalls ?? 0) + 1
    const normalized = (path ?? '.').replace(/\\/g, '/').replace(/^\.\/?/, '')
    if (normalized === '' || normalized === '.') {
      return [
        { name: 'sample-web', path: 'sample-web', isDirectory: true },
        { name: 'docs', path: 'docs', isDirectory: true },
        { name: 'notes.md', path: 'notes.md', isDirectory: false, size: 120 },
      ]
    }
    if (normalized === 'sample-web') {
      return [{ name: 'app', path: 'sample-web/app', isDirectory: true }]
    }
    if (normalized === 'sample-web/app') {
      return [
        {
          name: 'verify-e2e',
          path: 'sample-web/app/verify-e2e',
          isDirectory: true,
        },
      ]
    }
    return []
  }

  async readFile(
    sessionId: string,
    path: string,
    options: ReadFileOptions = {},
  ): Promise<HostFileRead> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(60)
    const normalized = path.replace(/\\/g, '/').replace(/^\.?\//, '')
    const imageKey = MOCK_IMAGE_FILES.find(key =>
      key.includes('verify-e2e')
        ? normalized === key
        : normalized === key || normalized.endsWith(`/${key}`),
    )
    if (imageKey !== undefined) {
      const data = mockPngBase64(imageKey)
      return {
        path,
        absolutePath: `C:/Demo/sample-web/${imageKey}`,
        bytes: data.length,
        offset: 0,
        eof: true,
        data,
      }
    }
    const textKey = Object.keys(MOCK_TEXT_FILES).find(
      key => normalized === key || normalized.endsWith(`/${key}`),
    )
    if (textKey !== undefined) {
      const bytes = new TextEncoder().encode(MOCK_TEXT_FILES[textKey])
      const offset = Math.max(0, Math.min(options.offset ?? 0, bytes.length))
      const end =
        options.length !== undefined
          ? Math.min(bytes.length, offset + Math.max(0, options.length))
          : bytes.length
      return {
        path,
        absolutePath: `C:/Demo/sample-web/${textKey}`,
        bytes: bytes.length,
        offset,
        eof: end >= bytes.length,
        data: bytesBase64(bytes.slice(offset, end)),
      }
    }
    throw new Error(`无法读取文件：${path}`)
  }

  async sessionUsage(sessionId: string): Promise<RemoteUsage> {    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(120)
    return this.usageFor(catalog, sessionId)
  }

  async historyStats(sessionId: string): Promise<HistoryStats> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(100)
    const usage = this.usageFor(catalog, sessionId)
    return (
      usage.historyStats ?? {
        turns: usage.sessionStats?.turns ?? 0,
        steps: usage.sessionStats?.steps ?? 0,
        windowScoped: true,
      }
    )
  }

  async sessionProjections(_sessionId: string): Promise<Record<string, unknown>> {
    return {}
  }

  async contextBreakdown(sessionId: string): Promise<ContextBreakdown | undefined> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(650)
    if (sessionId === 's-1') {
      return { toolsTokens: 12_200, messagesTokens: 164_455, estimated: true }
    }
    if (sessionId === 's-2') {
      return {
        systemTokens: 2_000,
        toolsTokens: 12_200,
        messagesTokens: 164_455,
        estimated: true,
      }
    }
    return undefined
  }

  async setMessageFeedback(
    sessionId: string,
    messageId: string,
    rating: 'positive' | 'negative',
  ): Promise<void> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(80)
    const scope = window as unknown as { __mockFeedback?: { sessionId: string; messageId: string; rating: string } }
    scope.__mockFeedback = { sessionId, messageId, rating }
  }

  private usageFor(catalog: HostCatalog, sessionId: string): RemoteUsage {
    const history = catalog.histories.get(sessionId) ?? []
    const turns = history.filter(message => message.role === 'user').length
    const steps = history.filter(message => message.role === 'tool').length
    const outputChars = history
      .filter(message => message.role === 'assistant')
      .reduce((sum, message) => sum + message.text.length, 0)
    const outputTokens = Math.max(outputChars > 0 ? Math.round(outputChars / 2) : 0, 0)

    if (sessionId === 's-1') {
      return {
        tokenUsage: {
          uncachedInputTokens: 2_400_000,
          cacheReadTokens: 143_600_000,
          cacheWriteTokens: 0,
          outputTokens: 1_200_000,
        },
        sessionStats: { turns: 1, steps: 8, decodeMs: 8_400, decodeTokens: 357 },
        historyStats: {
          turns: 1,
          steps: 8,
          llmMs: 4_700_000,
          toolMs: 170_827_000,
          ttftMs: 24_800,
          ttftSteps: 8,
          decodeMs: 8_400,
          decodeTokens: 357,
          windowScoped: false,
          breakdown: {
            systemTokens: 2_000,
            toolsTokens: 12_200,
            messagesTokens: 164_455,
            estimated: true,
          },
        },
        contextTokens: 178_655,
        contextWindow: 512_000,
        totalTokens: 146_000_000,
        cacheHitPercent: 99,
        decodeTokensPerSecond: 42.5,
      }
    }

    if (sessionId === 's-2') {
      return {
        tokenUsage: {
          uncachedInputTokens: 2_200_000,
          cacheReadTokens: 112_000_000,
          cacheWriteTokens: 0,
          outputTokens: 900_000,
        },
        sessionStats: { turns, steps, decodeMs: 7_200, decodeTokens: 240 },
        historyStats: {
          turns,
          steps,
          llmMs: 1_560_000,
          toolMs: 4_800_000,
          ttftMs: 18_600,
          ttftSteps: 6,
          decodeMs: 7_200,
          decodeTokens: 240,
          windowScoped: true,
        },
        contextTokens: 620_000,
        contextWindow: 512_000,
        totalTokens: 114_200_000,
        cacheHitPercent: 98,
        decodeTokensPerSecond: 33.3,
      }
    }

    const totalTokens = turns === 0 ? 0 : 1_200_000 + turns * 140_000
    const cacheReadTokens = Math.round(totalTokens * 0.965)
    const uncachedInputTokens = totalTokens - cacheReadTokens
    return {
      tokenUsage:
        turns === 0
          ? undefined
          : {
              uncachedInputTokens,
              cacheReadTokens,
              cacheWriteTokens: 0,
              outputTokens,
            },
      sessionStats: {
        turns,
        steps,
        decodeMs: turns > 0 ? 7_000 : undefined,
        decodeTokens: outputTokens,
      },
      contextTokens: turns === 0 ? undefined : 180_000 + outputTokens,
      contextWindow: 512_000,
      totalTokens: turns === 0 ? undefined : totalTokens,
      cacheHitPercent: turns === 0 ? undefined : (cacheReadTokens / totalTokens) * 100,
      decodeTokensPerSecond: turns > 0 ? 42.5 : undefined,
    }
  }

  async executeCommand(sessionId: string, line: string): Promise<CommandResult> {
    const catalog = this.requireCatalog()
    this.requireSession(catalog, sessionId)
    await sleep(420)
    const command = line.trim()
    if (/^\/goal(?:\s|$)/.test(command)) {
      catalog.sessionGoals ??= new Map()
      const objective = command.slice(5).trim()
      if (objective) catalog.sessionGoals.set(sessionId, objective)
      const goal = catalog.sessionGoals.get(sessionId)
      return {kind:'success', text:goal ? `目标（进行中）：${goal}` : '当前会话尚未设置目标。'}
    }
    if (command === '/plan') {
      return { kind: 'success', text: '已进入计划模式：后续动作会先给出计划，确认后再执行。' }
    }
    if (command === '/compact') {
      return { kind: 'success', text: '已压缩当前会话上下文（mock），保留最近的对话。' }
    }
    return { kind: 'error', text: `Host 不支持该指令：${command === '' ? '（空）' : command}` }
  }

  async cancel(sessionId: string): Promise<void> {
    const catalog = this.catalogs.get(this.connectedHost?.deviceId ?? '')
    this.clearTimers(sessionId)
    const session = catalog?.sessions.find(item => item.sessionId === sessionId)
    if (session !== undefined) {
      session.running = false
      session.updatedAt = Date.now()
    }
    this.emit({ type: 'assistant/done', sessionId })
    if (session !== undefined) {
      this.emit({ type: 'session/updated', sessionId, title: session.title, running: false, updatedAt: session.updatedAt })
    }
  }

  onEvent(handler: (event: ChatEvent) => void): () => void {
    this.eventHandlers.add(handler)
    return () => {
      this.eventHandlers.delete(handler)
    }
  }

  onState(handler: (state: ConnectionState) => void): () => void {
    this.stateHandlers.add(handler)
    return () => {
      this.stateHandlers.delete(handler)
    }
  }

  dispose(): void {
    this.disposed = true
    this.clearAllTimers()
    this.eventHandlers.clear()
    this.stateHandlers.clear()
  }

  // ------------------------------------------------------------- internal ---

  private openSessionId: string | undefined
  private readonly writeTurns = new Map<string, string>()

  private requireCatalog(): HostCatalog {
    if (this.connectedHost === undefined) throw new Error('尚未连接到主机')
    const catalog = this.catalogs.get(this.connectedHost.deviceId)
    if (catalog === undefined) throw new Error('主机数据不可用')
    return catalog
  }

  private requireSession(catalog: HostCatalog, sessionId: string): SessionInfo {
    const session = catalog.sessions.find(item => item.sessionId === sessionId)
    if (session === undefined) throw new Error('会话不存在')
    return session
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return
    this.state = next
    for (const handler of [...this.stateHandlers]) {
      try {
        handler(next)
      } catch {
        // listeners must not break the transport
      }
    }
  }

  private emit(event: ChatEvent): void {
    if (this.disposed) return
    for (const handler of [...this.eventHandlers]) {
      try {
        handler(event)
      } catch {
        // listeners must not break the transport
      }
    }
  }

  private later(sessionId: string, delay: number, fn: () => void): void {
    if (this.disposed) return
    const timer = setTimeout(() => {
      const timers = this.timers.get(sessionId)
      if (timers !== undefined) {
        const index = timers.indexOf(timer)
        if (index >= 0) timers.splice(index, 1)
      }
      fn()
    }, delay)
    const timers = this.timers.get(sessionId) ?? []
    timers.push(timer)
    this.timers.set(sessionId, timers)
  }

  private clearTimers(sessionId: string): void {
    const timers = this.timers.get(sessionId)
    if (timers === undefined) return
    for (const timer of timers) clearTimeout(timer)
    this.timers.delete(sessionId)
    if (this.writeTurns.delete(sessionId)) this.emit({ type: 'session/writeControl', sessionId, control: { canRelease: false } })
  }

  private clearAllTimers(): void {
    for (const sessionId of [...this.timers.keys()]) this.clearTimers(sessionId)
  }

  private finish(catalog: HostCatalog, sessionId: string, prompt: string): void {
    this.clearTimers(sessionId)
    const session = catalog.sessions.find(item => item.sessionId === sessionId)
    if (session !== undefined) {
      session.running = false
      session.updatedAt = Date.now()
      if (session.blank === true || session.title === '新建会话') {
        const title = prompt.replace(/\s+/g, ' ').slice(0, 24)
        session.title = title === '' ? '新会话' : title
        session.blank = false
      }
      this.emit({ type: 'session/updated', sessionId, title: session.title, running: false, updatedAt: session.updatedAt })
    }
    // Simulate the Host pushing refreshed projections after a turn completes.
    this.emit({ type: 'usage/updated', sessionId, usage: this.usageFor(catalog, sessionId) })
    this.emit({ type: 'assistant/done', sessionId })
  }

  /** Exposed for debugging in the browser console. */
  getOpenSessionId(): string | undefined {
    return this.openSessionId
  }
}

const PERMISSION_PRESETS: string[] = ['read-only', 'workspace-write', 'danger-full-access']

function normalizeServer(serverUrl: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, '')
  return trimmed === '' ? window.location.origin : trimmed
}

function readStoredAccount(): AccountInfo | undefined {
  try {
    const raw = window.localStorage.getItem(ACCOUNT_KEY)
    if (raw === null) return undefined
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'account' in parsed && typeof (parsed as { account: unknown }).account === 'string') {
      const value = parsed as { account: string; displayName?: unknown; serverUrl?: unknown }
      return {
        account: value.account,
        displayName: typeof value.displayName === 'string' ? value.displayName : undefined,
        serverUrl: typeof value.serverUrl === 'string' ? value.serverUrl : window.location.origin,
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

function writeStoredAccount(account: AccountInfo): void {
  try {
    window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account))
  } catch {
    // private mode — demo still works in-memory
  }
}

function removeStoredAccount(): void {
  try {
    window.localStorage.removeItem(ACCOUNT_KEY)
  } catch {
    // ignore
  }
}
