import assert from 'node:assert/strict'

export async function verifyArchiveSearch(browser, prepare, widths = [320, 1440]) {
  for (const width of widths) {
    const mobile = width < 720
    const {ctx, page} = await prepare(browser, mobile)
    try {
      await page.setViewport({ width, height: mobile ? 800 : 900, hasTouch: mobile, isMobile: mobile })
      await page.evaluate(() => {
        const archived = Array.from({length: 36}, (_, index) => ({
          backend: 'codex', sessionId: 'codex:arch-' + index,
          title: index === 29 || index === 31 ? '验收回归' : '项目记录 ' + (index + 1),
          cwd: index === 29 ? '/audit/project-alpha' : index === 31 ? '/audit/project-beta' : '/audit/project-' + index,
        }))
        const client = window.__dshClient
        client.listArchivedSessions = async () => archived
        client.setSessionArchived = async (id, value) => {
          if (value) throw new Error('Expected restore')
          window.restoredArchiveId = id
        }
      })
      if (mobile) {
        await page.tap('[data-testid="account-menu"]')
        await page.tap('[data-testid="mobile-show-archived-sessions"]')
      } else {
        await page.focus('[data-testid="show-archived-sessions"]')
        await page.keyboard.press('Enter')
      }
      const dialog = 'dialog.archived-sessions'
      const rows = dialog + ' li'
      const field = dialog + ' [aria-label="搜索已归档会话"]'
      await page.waitForSelector(rows + ':nth-child(36)')
      // A long list scrolls without pushing the search or close controls away.
      await page.$eval(dialog + ' ul', list => { list.scrollTop = list.scrollHeight })
      assert.ok(await page.$eval(dialog + ' ul', list => list.scrollTop > 0))
      assert.ok(await page.$eval(field, input => {
        const {left, top} = input.getBoundingClientRect()
        return input === document.elementFromPoint(left + 4, top + 4)
      }))
      if (mobile) await page.tap(field)
      await page.type(field, 'not-in-archive')
      await page.waitForSelector(dialog + ' [role="status"]')
      assert.equal((await page.$$(rows)).length, 0)
      if (mobile) await page.tap(dialog + ' [aria-label="清空搜索"]')
      else await page.keyboard.press('Escape')
      await page.waitForSelector(rows + ':nth-child(36)')
      assert.ok(await page.$eval(field, input => document.activeElement === input))
      await page.keyboard.type('验收回归')
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 2, {}, rows)
      const labels = await page.$$eval(rows, items => items.map(item => item.innerText))
      assert.ok(labels[0].includes('project-alpha') && labels[1].includes('project-beta'))
      await page.$eval(field, input => input.select())
      await page.keyboard.type('PROJECT-BETA')
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 1, {}, rows)
      const restore = rows + ' button'
      if (mobile) await page.tap(restore)
      else {
        await page.keyboard.press('Tab') // Clear search
        await page.keyboard.press('Tab') // Restore the matching result
        assert.ok(await page.$eval(restore, button => button === document.activeElement))
        await page.keyboard.press('Enter')
      }
      await page.waitForFunction(() => window.restoredArchiveId === 'codex:arch-31')
      await page.waitForSelector(restore, {hidden: true})
      await page.click(dialog + ' [aria-label="清空搜索"]')
      await page.waitForFunction(selector => document.querySelectorAll(selector).length === 35, {}, rows)
      await page.keyboard.press('Escape')
      await page.waitForSelector(dialog, {hidden: true})
    } finally { await ctx.close() }
  }
}
