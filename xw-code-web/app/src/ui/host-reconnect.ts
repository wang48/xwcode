import type { RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { ConnectionReplacedError } from '../lib/errors.js'

export const HOST_RETRY_DELAYS = [1500, 4000, 10000, 30000] as const

const loginIssue = /unauthori[sz]ed|\b401\b|session (?:expired|is no longer valid)|sign in (?:again|first)/i
const originIssue = /403|configured public origin/i
const identityIssue = /identity key|identity mismatch|identity changed/i
const versionIssue = /unsupported|not support|incompatible|update the .*plugin/i

export function needsConnectionAction(error: unknown) {
  return error instanceof Error && (error instanceof ConnectionReplacedError ||
    [loginIssue, originIssue, identityIssue, versionIssue].some(rule => rule.test(error.message)))
}

interface HostRecoveryEvents {
  attempting(host: RemoteHostInfo): void
  hosts(list: RemoteHostInfo[]): void
  connected(host: RemoteHostInfo): void
  failed(error: unknown, stage: 'directory' | 'host'): void
}

export function connectionIssue(error: unknown, stage: 'directory' | 'host'): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (/[\u3400-\u9fff]/.test(message)) return message
  if (loginIssue.test(message)) return '登录已过期，请重新登录后连接主机。'
  if (originIssue.test(message)) return '服务器拒绝了这个地址。请使用电脑端「设备配对」显示的地址登录。'
  if (identityIssue.test(message)) return '无法验证主机身份。请在主机上检查设备注册状态后重试。'
  if (versionIssue.test(message)) return '主机版本不兼容。请更新电脑上的主机服务后重试。'
  if (/rate[_ ]?limit|\b429\b/i.test(message)) return '服务器请求过于频繁，请稍后重试。'
  if (/cannot reach the server|failed to fetch|networkerror|load failed/i.test(message)) return '无法访问服务器。请检查网络和服务器地址后重试。'
  if (/timed? ?out|timeout|did not answer in time/i.test(message)) {
    return stage === 'directory' ? '服务器响应超时，请稍后重试。' : '主机响应超时，请检查这台电脑的网络和主机服务后重试。'
  }
  return stage === 'directory' ? '无法读取服务器的主机列表，请检查网络后重试。' : '无法与主机建立连接，请检查这台电脑的主机服务后重试。'
}

/** One connection intent per signed-in client. A new host or an explicit
 * disconnect invalidates both queued retries and late handshake callbacks. */
export class HostReconnect {
  private target?: RemoteHostInfo
  private generation = 0
  private attempts = 0
  private waitForUser = false
  private pending?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly client: Pick<RemoteClient, 'listHosts' | 'connect'>,
    private readonly events: HostRecoveryEvents,
    private readonly delays: readonly number[] = HOST_RETRY_DELAYS,
  ) {}

  clear() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = undefined
    this.target = undefined
    this.attempts = 0
    this.waitForUser = false
    this.generation++
  }

  watch(host: RemoteHostInfo) {
    if (host.deviceId === this.target?.deviceId) return
    this.clear()
    this.target = host
  }

  schedule(error?: Error) {
    if (!this.target || this.waitForUser) return
    if (needsConnectionAction(error)) {
      clearTimeout(this.timer)
      this.timer = undefined
      this.waitForUser = true
      this.events.failed(error, 'host')
      return
    }
    if (this.pending || this.timer !== undefined || !this.delays.length) return
    const delay = this.delays[Math.min(this.attempts, this.delays.length - 1)]
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.attempts++
      void this.retry()
    }, delay)
  }

  /** The initial selection already has a fresh directory entry. All later
   * retries look up this exact device again, including its current identity. */
  retry(known?: RemoteHostInfo): Promise<void> {
    if (this.pending) return this.pending
    const target = this.target
    if (!target) return Promise.resolve()
    this.waitForUser = false
    clearTimeout(this.timer)
    this.timer = undefined
    const generation = this.generation
    const attempt = async () => {
      this.events.attempting(target)
      let stage: 'directory' | 'host' = known ? 'host' : 'directory'
      try {
        let host = known
        if (!host) {
          const list = await this.client.listHosts()
          if (this.generation !== generation) return
          this.events.hosts(list)
          host = list.find(candidate => candidate.deviceId === target.deviceId)
        }
        if (!host) throw new Error(`服务器的主机列表中找不到「${target.name}」。请检查该主机是否仍使用当前账号。`)
        if (!host.online) throw new Error(`主机「${host.name}」当前离线。请在这台电脑上检查主机服务。`)
        stage = 'host'
        await this.client.connect(host)
        if (this.generation !== generation || this.waitForUser) return
        this.target = host
        this.attempts = 0
        this.events.connected(host)
      } catch (error) {
        if (this.generation !== generation || this.waitForUser) return
        this.pending = undefined
        if (error instanceof Error && needsConnectionAction(error)) this.schedule(error)
        else {
          this.events.failed(error, stage)
          this.schedule()
        }
      } finally {
        if (this.generation === generation) this.pending = undefined
      }
    }
    // Register the attempt before the first callback or synchronous failure.
    this.pending = Promise.resolve().then(() => {
      if (generation === this.generation) return attempt()
    })
    return this.pending
  }
}
