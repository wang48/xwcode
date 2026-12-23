import assert from 'node:assert/strict'
import { assertWorkspaceAction } from './e2e-first-connection.mjs'

export async function verifySessionStart(browser, prepare) {
  const start = '[data-testid="session-start"]'
  const recent = start + ' [data-recent-id]'
  const create = '[data-testid="session-start-new"]'
  const { ctx, page } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    const list = client.listSessions
    window.addMockCodexSession('codex:blank')
    window.addMockCodexSession('codex:third')
    window.addMockCodexSession('codex:older')
    const order = ['codex:blank', 'codex:review-1', 'codex:other', 'codex:third', 'codex:older']
    const now = Date.now()
    client.listSessions = async () => (await list()).filter(s => s.backend === 'codex').map(s => ({
      ...s, blank: s.sessionId === 'codex:blank', updatedAt: now - order.indexOf(s.sessionId) * 60_000,
      cwd: '/projects/' + 'a-long-workspace-name'.repeat(12),
    }))
    client.history = async () => []
    client.openSession = async () => {}
  })
  try {
    await page.waitForSelector(recent, { visible: true })
    await assertWorkspaceAction(page, create)
    assert.deepEqual(await page.$$eval(recent, buttons => buttons.map(el => el.dataset.recentId)),
      ['codex:review-1', 'codex:other', 'codex:third'])
    await page.setViewport({ width: 720, height: 540 })
    assert.ok(await page.$eval(start, el => {
      const scroll = el.closest('.chat-scroll')
      return scroll.scrollWidth === scroll.clientWidth && scroll.scrollHeight === scroll.clientHeight
    }), 'Long titles and workspace names must not push the start screen outside a narrow desktop pane')
    await page.type('#composer-input', 'unsent task')
    await page.click(create)
    await page.waitForSelector('dialog.host-action-dialog[open]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('dialog.host-action-dialog[open]', { hidden: true })
    assert.equal(await page.$eval('#composer-input', input => input.value), 'unsent task')
    await page.focus(recent)
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-testid="chat-title"]')
    assert.match(await page.$eval('[data-testid="chat-title"]', el => el.textContent), /^C shared/)
    assert.equal(await page.$(start), null)
    assert.equal(await page.$eval('#composer-input', input => input.value), '')
  } finally {
    await ctx.close()
  }
}
