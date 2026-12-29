// Opt-in on Windows. Set CLAUDE_CODE_EXECUTABLE to a compatible official CLI.
// Synthetic Claude-3p Code index and local model only. No saved consent or login.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, existsSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { createDshModel } from './plugin-chat.mjs'

export async function verifyLocalClaude({ startElectron, getFreePort, Cdp, sleep, waitForExit, clickControl }) {
  const cli = process.env.CLAUDE_CODE_EXECUTABLE
  assert.equal(process.platform, 'win32')
  assert.ok(cli && isAbsolute(cli) && existsSync(cli), 'Specify a local Claude Code executable')
  const home = mkdtempSync(join(import.meta.dirname, '.userdata-claude-'))
  const profile = join(home, 'profile')
  const cwd = join(home, 'project')
  const env = {
    HOME: home, USERPROFILE: home, TEMP: home, TMP: home, APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'), CLAUDE_CODE_EXECUTABLE: cli, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_API_KEY: 'local-fixture-only', DISABLE_AUTOUPDATER: '1', DSH_DESKTOP_USER_DATA: profile,
    DSH_HOST_CWD: cwd, DSH_HOST_CODEX: '0', DSH_HOST_FORCE_RELAY: '1', DSH_DESKTOP_NO_STUB_FALLBACK: '1',
  }
  for (const key of ['PATH', 'SystemRoot', 'SystemDrive', 'WINDIR', 'ComSpec', 'PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const id = randomUUID()
  const index = join(env.LOCALAPPDATA, 'Claude-3p', 'claude-code-sessions', randomUUID(), randomUUID())
  const model = createDshModel(undefined, messages => {
    const data = JSON.stringify(messages)
    if (!data.includes('ROUND_TWO_TEST')) return 'ANSWER_ONE_OK'
    return data.includes('ROUND_ONE_TEST') && data.includes('ANSWER_ONE_OK') ? 'ANSWER_TWO_OK' : 'MISSING_CONTEXT'
  })
  let child, page
  try {
    for (const dir of [cwd, index, env.APPDATA, env.CLAUDE_CONFIG_DIR]) mkdirSync(dir, { recursive: true })
    await once(model.listen(0, '127.0.0.1'), 'listening')
    env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + model.address().port
    const { stdout } = await promisify(execFile)(cli, ['--print', '--output-format', 'json', '--safe-mode', '--tools', '',
      '--strict-mcp-config', '--disable-slash-commands', '--permission-prompts', 'none', '--session-id', id, 'ROUND_ONE_TEST'],
    { cwd, env, windowsHide: true, timeout: 30000 })
    assert.equal(JSON.parse(stdout).result, 'ANSWER_ONE_OK')
    const sessionId = 'local_' + randomUUID()
    writeFileSync(join(index, sessionId + '.json'), JSON.stringify({
      recordKind: 'ccd', sessionId, cliSessionId: id, cwd, title: 'Windows 本机续聊验证', isArchived: false,
    }))
    const port = await getFreePort()
    // Chromium on Windows requires a normal Windows shell profile. All
    // account and Agent stores still point to the isolated fixture.
    const shell = { ...env, DSH_HOME: join(home, 'dsh'), CODEX_HOME: join(home, 'codex') }
    delete shell.USERPROFILE
    delete shell.HOME
    child = startElectron(profile, port, [], shell)
    async function open(prefix) {
      const until = Date.now() + 50000
      while (Date.now() < until && child.exitCode === null) {
        const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json()).catch(() => [])
        const target = pages.find(p => p.type === 'page' && p.url.startsWith(prefix))
        if (target) return Cdp.connect(target.webSocketDebuggerUrl)
        await sleep(150)
      }
      throw new Error('Missing desktop page ' + prefix + ' (exit ' + child.exitCode + ')')
    }
    const selector = css => 'document.querySelector(' + JSON.stringify(css) + ')'
    page = await open('file:')
    const button = selector('[data-testid=start-this-computer]:enabled')
    await page.waitFor(button + '?.checkVisibility()', 15000, 'open private workspace')
    await clickControl(page, button)
    page.close()
    page = await open('http://127.0.0.1:')
    async function openSession() {
      await page.waitFor("window.__dshClient?.getState()==='connected'", 45000, 'connect')
      await page.evaluate(selector('[data-testid=sidebar-toggle][aria-expanded=false]') + '?.click()')
      const row = selector('[data-testid=session-item][data-session-id="claude:' + id + '"]')
      await page.waitFor('!!' + row, 18000, 'discover local Claude-3p session')
      await page.evaluate(row + '.click()')
      await page.waitFor("document.body.innerText.includes('ANSWER_ONE_OK')", 15000, 'open original reply')
    }
    await openSession()
    const state = JSON.parse(readFileSync(join(profile, 'desktop-status.json'), 'utf8'))
    assert.equal(state.bindAddress, '127.0.0.1')
    assert.equal(state.hostHealth?.acp?.claudeDesktopMode, 'text')
    assert.equal(existsSync(join(profile, 'host', 'claude-desktop-consent.json')), false)
    const input = selector('[data-testid=composer-input]')
    await page.waitFor('!!' + input, 9000, 'composer')
    await page.evaluate(input + '.focus()')
    await page.send('Input.insertText', { text: 'ROUND_TWO_TEST' })
    const send = selector('[data-testid=composer-send]:enabled')
    await page.waitFor('!!' + send, 6000, 'send enabled')
    await page.evaluate(send + '.click()')
    const answer = "document.body.innerText.includes('ANSWER_TWO_OK')"
    await page.waitFor(answer, 45000, 'same thread with original context')
    await page.send('Page.reload', { ignoreCache: true })
    await page.waitFor("document.readyState === 'complete' && !document.body.innerText.includes('ANSWER_TWO_OK')", 15000, 'page reloaded')
    await openSession()
    await page.waitFor(answer, 20000, 'persisted reply')
    const transcript = await page.evaluate("Array.from(document.querySelectorAll('[data-testid=chat-message]'),m=>m.innerText)")
    const markers = transcript.flatMap(line => line.match(/ROUND_ONE_TEST|ANSWER_ONE_OK|ROUND_TWO_TEST|ANSWER_TWO_OK/g) || [])
    assert.deepEqual(markers, ['ROUND_ONE_TEST', 'ANSWER_ONE_OK', 'ROUND_TWO_TEST', 'ANSWER_TWO_OK'])
    console.log('PASS automatic local Claude-3p discovery, text continuation and two persisted turns on the same thread')
  } finally {
    if (page) {
      await page.evaluate('setTimeout(()=>window.desktopShell.quitApp(),20);true').catch(() => {})
      page.close()
    }
    if (child && (await waitForExit(child, 14000)).timedOut) child.kill()
    model.closeAllConnections()
    model.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}
