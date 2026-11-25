import type { ConnectionState } from '../lib/types'

export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  connected: '已连接',
  connecting: '连接中',
  disconnected: '未连接',
  error: '连接异常',
  idle: '等待连接',
}
