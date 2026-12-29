import type { RemoteClient, RemoteHostInfo } from '../lib/types.js'
import { ConnectionReplacedError, SignInRequiredError } from '../lib/errors.js'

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

export function needsLogin(error: unknown) {
  return error instanceof SignInRequiredError || (error instanceof Error && loginIssue.test(error.message))
}

export function connectionIssue(error: unknown, stage: 'directory' | 'host', direct = false): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (direct) {
    const reason = message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    return /[\u3400-\u9fff]/.test(reason) ? reason : '本机会话服务暂不可用，请重试或在「应用与维护」中检查。'
  }
  if (/[\u3400-\u9fff]/.test(message)) return message
  if (loginIssue.test(message)) return '登录已过期，请重新登录后连接电脑。'
  if (originIssue.test(message)) return '登录地址不匹配。请核对第一台电脑上「我的电脑 → 添加另一台电脑」里的地址。'
  if (identityIssue.test(message)) return '无法验证电脑身份。请在那台电脑的「我的电脑」中检查配对状态。'
  if (versionIssue.test(message)) return '版本不兼容。请更新那台电脑上的 XW Code 后重试。'
  if (/rate[_ ]?limit|\b429\b/i.test(message)) return '请求过于频繁，请稍后重试。'
  if (/cannot reach the server|failed to fetch|networkerror|load failed/i.test(message)) return '无法访问登录地址。请检查网络并核对地址。'
  if (/timed? ?out|timeout|did not answer in time/i.test(message)) {
    return stage === 'directory' ? '读取电脑列表超时，请稍后重试。' : '这台电脑响应超时。请检查网络，并保持 XW Code 运行。'
  }
  return stage === 'directory' ? '无法读取电脑列表，请检查网络后重试。' : '无法连接这台电脑。请检查网络，并保持 XW Code 运行。'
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

  get inFlight() {
    return this.pending !== undefined
  }

  // An out-of-band recovery also supersedes any queued retry. Keep watching
  // the same target so a subsequent outage starts with the shortest delay.
  recovered() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.attempts = 0
  }

  clear() {
    this.recovered()
    this.pending = undefined
    this.target = undefined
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
      // A cached offline entry also stops here, before the first handshake.
      let stage: 'directory' | 'host' = 'directory'
      try {
        let host = known
        if (!host) {
          const list = await this.client.listHosts()
          if (this.generation !== generation) return
          this.events.hosts(list)
          host = list.find(candidate => candidate.deviceId === target.deviceId)
        }
        if (!host) throw new Error(`账号里暂时找不到「${target.name}」。请确认这台电脑仍在共享，或断开连接。`)
        if (!host.online) throw new Error(`「${host.name}」当前离线。请唤醒这台电脑并打开 XW Code。`)
        stage = 'host'
        await this.client.connect(host)
        if (this.generation !== generation || this.waitForUser) return
        this.target = host
        this.events.connected(host)
        this.attempts = 0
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
