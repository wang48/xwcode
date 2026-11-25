const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { randomUUID } = require('node:crypto')

// Only the main process receives the DSH launch token and authenticated cookie.
async function startRuntime(home, port, onSpawn) {
  const origin = 'http://127.0.0.1:' + port
  const desktop = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness')
  const executable = path.join(desktop, 'DeepSeek Harness.exe')
  const bundled = process.platform === 'win32' && fs.existsSync(executable)
  const entry = bundled
    ? path.join(desktop, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
    : path.join(home, 'profiles', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  const args = ['web', '--no-open', '--host', '127.0.0.1', '--port', String(port)]
  const hasEntry = bundled || fs.existsSync(entry)
  const child = spawn(bundled ? executable : hasEntry ? process.execPath : 'dsh', hasEntry ? ['--expose-internals', entry, ...args] : args, {
    env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  })
  onSpawn?.(child)
  try {
    const link = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待本机 DSH 启动超时。')), 60000)
      const lines = createInterface({ input: child.stdout })
      lines.on('line', line => {
        const match = /^dsh web: (https?:\/\/\S+)\s*$/.exec(line.trim())
        const url = match && URL.parse(match[1])
        if (url?.origin === origin && url.pathname === '/' && url.searchParams.has('token')) {
          clearTimeout(timer)
          resolve(url)
        }
      })
      const failed = () => { clearTimeout(timer); reject(new Error('本机 DSH 启动失败，请检查安装和配置。')) }
      child.once('error', failed)
      child.once('exit', failed)
    })
    const auth = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(10000) })
    const cookie = auth.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    if (!cookie || auth.status < 300 || auth.status >= 400) throw new Error('本机 DSH 会话认证失败。')
    async function call(method, payload) {
      const rpcId = randomUUID()
      const res = await fetch(origin + '/api/' + method, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: origin },
        body: JSON.stringify({ type: 'client-request', method, rpcId, payload }), signal: AbortSignal.timeout(60000),
      })
      if (!res.ok) throw new Error('DSH 请求失败（HTTP ' + res.status + '）')
      const data = await res.json()
      if (data.rpcId !== rpcId || !data.result?.ok) throw new Error(data.result?.error?.message || 'DSH 未确认请求。')
      return data.result.value
    }
    return { child, call }
  } catch (error) {
    child.kill()
    throw error
  }
}
module.exports = { startRuntime }
