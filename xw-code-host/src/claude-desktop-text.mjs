import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { RpcError } from '../vendor/ds-harness-remote/dist/safe-error.js'
import { classifyClaudeFailure } from './claude-failure.mjs'

// No ACP/SDK installed: continue an existing, verified Code session using the
// user's CLI. No new sessions, shell, model override, MCP, skills or tools.
// Only the CLI reads its own login. Never pass Host/Relay secrets to a child.
function cliEnvironment() {
  const env = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SystemRoot|SystemDrive|WINDIR|ComSpec|PATHEXT|PATH|TEMP|TMP|TMPDIR|LANG|LC_ALL|CLAUDE_CONFIG_DIR|NODE_EXTRA_CA_CERTS|HTTPS?_PROXY|NO_PROXY|ANTHROPIC_(?:BASE_URL|API_KEY|AUTH_TOKEN)|CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC)$/i.test(name)) env[name] = value
  }
  return env
}

function stopped() { return new RpcError('CURSOR_UPSTREAM_ERROR', 'Claude Code did not confirm the original session.') }

export class DesktopTextTurns {
  #active = new Map()
  #closed = false
  constructor(binary) { this.binary = binary }

  async prompt(id, cwd, prompt, notify) {
    if (this.#closed || !isAbsolute(this.binary) || this.#active.has(id) || this.#active.size >= 30) throw stopped()
    if (!Array.isArray(prompt) || !prompt.length || !prompt.every(p => p.type === 'text' && typeof p.text === 'string')) throw stopped()
    const args = ['--print', '--resume', id, '--output-format', 'json', '--safe-mode', '--tools', '',
      '--strict-mcp-config', '--disable-slash-commands', '--permission-prompts', 'none']
    const turn = {}
    turn.done = new Promise((resolve, reject) => {
      const child = execFile(this.binary, args, {
        cwd, env: cliEnvironment(), shell: false, windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      }, (error, stdout, stderr) => {
        clearTimeout(turn.timeout)
        clearTimeout(turn.kill)
        if (turn.cancelled) return resolve({ stopReason: 'cancelled' })
        let result
        try { result = JSON.parse(stdout) } catch { /* Only a validated JSON result may leave this process. */ }
        if (turn.timedOut || error || result?.is_error) {
          const code = turn.timedOut ? 'CLAUDE_UPSTREAM_TIMEOUT' : classifyClaudeFailure({ message: result?.result, data: stderr })
          return reject(new RpcError(code, 'Claude Code did not finish this turn.'))
        }
        if (result?.session_id !== id || result.type !== 'result' || result.subtype !== 'success' ||
            typeof result.result !== 'string' || !result.result.trim()) return reject(stopped())
        notify({ kind: 'notification', method: 'session/update', params: { sessionId: id, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result.result },
        } } })
        resolve({ stopReason: 'end_turn' })
      })
      turn.cancel = () => {
        if (turn.kill) return
        turn.cancelled = !turn.timedOut
        child.kill('SIGTERM')
        turn.kill = setTimeout(() => child.kill('SIGKILL'), 2000)
        turn.kill.unref()
      }
      turn.timeout = setTimeout(() => { turn.timedOut = true; turn.cancel() }, 10 * 60_000)
      turn.timeout.unref()
      // Keep the prompt out of process listings, even if it starts with '-'.
      child.stdin?.on('error', () => { /* execFile also reports a failed child. */ })
      child.stdin?.end(prompt.map(part => part.text).join('\n'))
    })
    this.#active.set(id, turn)
    try { return await turn.done } finally { this.#active.delete(id) }
  }

  async cancel(id) {
    const turn = this.#active.get(id)
    turn?.cancel?.()
    await turn?.done.catch(() => {})
    return { stopReason: 'cancelled' }
  }

  async close() {
    this.#closed = true
    await Promise.all([...this.#active.keys()].map(id => this.cancel(id)))
  }
}
