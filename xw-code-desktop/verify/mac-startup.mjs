import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

assert.equal(process.platform, 'darwin', 'This smoke test launches the native macOS app.')
const bundle = process.argv[2]
assert.ok(bundle?.endsWith('.app'), 'Supply an extracted .app bundle.')
const profile = await mkdtemp(path.join(os.tmpdir(), 'xw-code-smoke-'))
// Fresh profiles open the setup page. Exercise a configured, loopback-only
// desktop's normal startup and restore path without writing to a user's profile.
await writeFile(path.join(profile, 'resume.json'), JSON.stringify({ destination: 'local', running: true }))
const app = spawn(path.join(bundle, 'Contents/MacOS/XW Code'), [], {
  env: { ...process.env, DSH_DESKTOP_USER_DATA: profile, DSH_DESKTOP_NO_STUB_FALLBACK: '1' },
  stdio: 'inherit',
})
const closed = once(app, 'close')
try {
  let status
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    assert.ok(app.exitCode === null && app.signalCode === null, 'The desktop app exited during startup.')
    try {
      status = JSON.parse(await readFile(path.join(profile, 'desktop-status.json'), 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    if (status?.phase === 'error' || status?.hostStatus === 'error') throw new Error(status.lastError)
    if (status?.phase === 'ready' && status.hostStatus === 'ready') break
    await sleep(500)
  }
  assert.equal(status?.phase, 'ready')
  assert.equal(status.hostStatus, 'ready')
  assert.equal(status.hostMode, 'real')
  assert.equal(new URL(status.url).hostname, '127.0.0.1')
  const response = await fetch(status.url, { signal: AbortSignal.timeout(5000) })
  assert.equal(response.status, 200)
  assert.match(await response.text(), /XW Code/i)
} finally {
  if (app.exitCode === null && app.signalCode === null) {
    app.kill('SIGTERM')
    const fallback = setTimeout(() => app.kill('SIGKILL'), 10_000)
    try { await closed } finally { clearTimeout(fallback) }
  }
  await rm(profile, { recursive: true, force: true })
}
