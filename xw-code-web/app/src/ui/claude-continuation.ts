import { splitAgentSessionId } from '../lib/session-id.js'
import type { RemoteClient, SessionInfo } from '../lib/types.js'

export type ClaudeReleaseResult = 'released' | 'launched' | false

interface ClaudeRelease {
  client: Pick<RemoteClient, 'releaseClaudeForDesktop' | 'hostRuntimeCapabilities' | 'listBackendCatalog'>
  session: SessionInfo
  hostId: string
  cwd: string
  launch: boolean
  desktop?: Window['desktopHandoff']
  current: () => boolean
}

export async function releaseClaudeInput({ client, session, hostId, cwd, launch, desktop, current }: ClaudeRelease): Promise<ClaudeReleaseResult> {
  const { backend, nativeId } = splitAgentSessionId(session.sessionId)
  if (backend !== 'claude' || !client.releaseClaudeForDesktop || !current()) return false
  const receipt = await client.releaseClaudeForDesktop(session.sessionId)
  if (!current()) return false
  if (!launch || session.claudeDesktop) return 'released'

  // A CLI session can acquire a Code tab while the release is in flight.
  // Importing it a second time would create a duplicate native session.
  if (client.hostRuntimeCapabilities?.()?.claudeDesktop === 'supported') {
    const catalog = await client.listBackendCatalog('claude')
    if (!current()) return false
    const row = catalog.sessions.find(item => item.sessionId === session.sessionId)
    if (!row || row.claudeDesktop || row.cwd !== cwd) return 'released'
  }
  if (!receipt || !desktop) throw new Error('未收到本机交还确认，请更新桌面应用或在原项目中手动恢复。')
  const status = await desktop.claudeStatus(hostId)
  if (!current()) return false
  if (!status.available) return 'released'
  return await desktop.resumeClaude(hostId, nativeId, cwd, receipt) ? 'launched' : false
}
