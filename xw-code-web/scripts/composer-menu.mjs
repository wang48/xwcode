import assert from 'node:assert/strict'

function installMenuFixture() {
  const client = window.__dshClient
  const models = Array.from({ length: 24 }, (_, i) => ({ id: 'm' + i, name: 'Model ' + i }))
  models[20].serviceTiers = [{ id: 'priority', name: 'Fast', description: '1.5x speed' }]
  client.sessionModels = async () => ({
    current: { provider: 'codex', model: 'm20', serviceTier: 'priority' },
    groups: [{ id: 'codex', name: 'Codex', models }],
    routable: true,
    permissionPreset: 'auto-review',
  })
  client.history = async () => []
  client.selectModel = async (_, selection) => selection
}

const model = '[data-testid="composer-model"]'
const permission = '[data-testid="composer-permission"]'
const input = '[data-testid="composer-input"]'
const panel = '.composer-pop'
const active = (page, selector) => page.waitForSelector(selector + ':focus')

export async function verifyComposerMenu(browser, prepare, row) {
  const { ctx, page, root } = await prepare(browser, false, 'ready', false, installMenuFixture)
  try {
    await page.click(row(root, 'Codex', 'codex:review-1'))
    await page.waitForSelector(model + ' ::-p-text(Model 20)')
    await page.focus(model)
    await page.keyboard.press('Enter')
    await active(page, '[data-model-id="m20"]')
    assert.ok(await page.$eval('[data-model-id="m20"]', el => {
      const list = el.closest('.pop-scroll').getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1
    }), 'Keyboard opening must reveal the selected model, even below the speed choices')
    await page.keyboard.press('End')
    await active(page, '[data-model-id="m23"]')
    await page.keyboard.press('ArrowUp')
    await active(page, '[data-model-id="m22"]')
    await page.keyboard.press('Enter')
    await active(page, model)
    await page.waitForSelector(model + ' ::-p-text(Model 22)')

    await page.keyboard.press('ArrowDown')
    await active(page, '[data-model-id="m22"]')
    await page.evaluate(() => {
      window.__dshClient.selectModel = (_, choice) => new Promise(resolve => {
        window.finishSelection = () => resolve(choice)
      })
    })
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-model-id="m21"][aria-disabled="true"]')
    await page.click(input)
    await page.waitForSelector(panel, { hidden: true })
    await active(page, input)
    await page.type(input, 'draft')
    await page.focus(permission)
    await page.keyboard.press('Space')
    await active(page, '[data-preset="auto-review"]')
    await page.evaluate(() => window.finishSelection())
    await page.waitForSelector(model + ' ::-p-text(Model 21)')
    assert.ok(await page.$('[data-preset="auto-review"]:focus'), 'A late model response cannot dismiss the new picker')

    await page.evaluate(() => {
      window.__dshClient.selectPermission = async () => { throw new Error('权限切换未获确认') }
    })
    await page.keyboard.press('Home')
    await active(page, '[data-preset="workspace-write"]')
    await page.keyboard.press('Enter')
    await page.waitForSelector(panel + ' [role="alert"]')
    assert.ok(await page.$('[data-preset="workspace-write"]:focus'), 'Keep the choice focused for a retry')
    assert.equal(await page.$('.composer-hint.warn'), null, 'Do not duplicate the menu error above the draft')
    await page.evaluate(() => { window.__dshClient.selectPermission = async () => {} })
    await page.keyboard.press('Enter')
    await active(page, permission)
    await page.keyboard.press('Enter')
    await active(page, '[data-preset="auto-review"]')
    await page.keyboard.press('Escape')
    await active(page, permission)
    assert.equal(await page.$eval(input, el => el.value), 'draft')
  } finally {
    await ctx.close()
  }

  const phone = await prepare(browser, true, 'ready', false, installMenuFixture)
  try {
    await phone.page.tap(row(phone.root, 'Codex', 'codex:review-1'))
    await phone.page.setViewport({ width: 320, height: 430, isMobile: true, hasTouch: true })
    await phone.page.waitForSelector(permission + ' ::-p-text(帮我批准)')
    await phone.page.tap(permission)
    const picker = panel + '[data-kind="permissions"]'
    await phone.page.waitForSelector(picker)
    assert.ok(await phone.page.$eval(picker, el => {
      const list = el.querySelector('.pop-scroll')
      const close = el.querySelector('.pop-close')
      const top = close.getBoundingClientRect().top
      list.scrollTop = list.scrollHeight
      return list.scrollTop > 0 && close.getBoundingClientRect().top === top &&
        [...el.querySelectorAll('.pop-item-sub')].every(sub => sub.scrollWidth <= sub.clientWidth + 1)
    }), 'On short phones permission text wraps and only the choices scroll')
    await phone.page.tap(picker + ' .pop-close')
    await phone.page.waitForSelector(panel, { hidden: true })
    assert.equal(await phone.page.$(input + ':focus'), null)
  } finally {
    await phone.ctx.close()
  }
}
