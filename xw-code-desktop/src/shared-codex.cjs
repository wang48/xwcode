const { execFile, spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')

function codexThreadUrl(threadId) {
  if (typeof threadId !== 'string' || threadId.length !== 36 ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(threadId)) {
    throw new Error('无效的 Codex 会话 ID。')
  }
  return 'codex://threads/' + threadId.toLowerCase()
}

async function resolveSharedCodexBinary(hostEntry) {
  const { stdout } = await promisify(execFile)(process.execPath, [hostEntry, '--print-codex-binary'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 10000, windowsHide: true,
  })
  return JSON.parse(stdout)
}

// The renderer can copy the command, but never receives the bearer token itself.
function terminalCommand(binary, endpoint, tokenFile, platform = process.platform) {
  if (platform === 'win32') {
    const quote = value => "'" + value.replaceAll("'", "''") + "'"
    return `& { $previousToken = $env:XW_CODE_TUI_TOKEN; try { $env:XW_CODE_TUI_TOKEN = (Get-Content -Raw -LiteralPath ${quote(tokenFile)}).Trim(); & ${quote(binary)} --remote ${quote(endpoint)} --remote-auth-token-env XW_CODE_TUI_TOKEN resume --all --include-non-interactive } finally { $env:XW_CODE_TUI_TOKEN = $previousToken } }`
  }
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  return `XW_CODE_TUI_TOKEN="$(cat ${quote(tokenFile)})" ${quote(binary)} --remote ${quote(endpoint)} --remote-auth-token-env XW_CODE_TUI_TOKEN resume --all --include-non-interactive`
}

async function startSharedCodex({ profile, binary, port, cwd, onExit }) {
  const endpoint = 'ws://127.0.0.1:' + port
  const directory = await fs.mkdtemp(path.join(profile, 'codex-control-'))
  const tokenFile = path.join(directory, 'token')
  const clean = async () => {
    await fs.rm(tokenFile, { force: true })
    await fs.rmdir(directory)
  }
  try {
    await fs.writeFile(tokenFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
    const child = spawn(binary, ['app-server', '--listen', endpoint, '--ws-auth', 'capability-token',
      '--ws-token-file', tokenFile], { cwd, windowsHide: true, stdio: 'ignore' })
    let stopping = false
    const closed = new Promise(resolve => child.once('close', resolve))
    const failed = new Promise((_, reject) => {
      child.once('error', reject)
      child.once('close', code => reject(new Error('Codex 服务已退出 (' + code + ')')))
    })
    try {
      const deadline = Date.now() + 15000
      for (;;) {
        const response = await Promise.race([failed, fetch('http://127.0.0.1:' + port + '/readyz',
          { redirect: 'error', signal: AbortSignal.timeout(1000) }).catch(() => null)])
        if (response?.ok) break
        if (Date.now() >= deadline) throw new Error('无法启动共享 Codex 服务，请检查本机 Codex CLI 版本。')
        await Promise.race([failed, new Promise(resolve => setTimeout(resolve, 120))])
      }
    } catch (error) {
      child.kill()
      await closed
      throw error
    }
    const disposed = closed.then(async () => {
      if (!stopping) onExit()
      await clean()
    })
    disposed.catch(() => {})
    return {
      endpoint, tokenFile, command: terminalCommand(binary, endpoint, tokenFile),
      get running() { return child.exitCode === null && child.signalCode === null },
      async stop() {
        stopping = true
        child.kill()
        const timeout = setTimeout(() => child.kill('SIGKILL'), 3000)
        try { await disposed } finally { clearTimeout(timeout) }
      },
    }
  } catch (error) {
    await clean().catch(() => {})
    throw error
  }
}

module.exports = { codexThreadUrl, startSharedCodex, terminalCommand, resolveSharedCodexBinary }
