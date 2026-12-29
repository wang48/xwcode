import assert from 'node:assert/strict'

const start = '[data-testid="session-start-new"]'
const dialog = 'dialog.host-action-dialog[open]'
const choose = name => dialog + ' [data-testid="choose-' + name + '"]'

export async function checkCreateContext(browser, prepare) {
  const { page, ctx } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    const list = client.listWorkspaces
    client.listWorkspaces = async () => (await list()).map(item =>
      window.replaced && item.backend === 'codex' && item.workspaceId === 'other'
        ? { ...item, path: '/replacement' } : item)
    window.calls = []
    client.createSession = async options => { window.calls.push(options); throw new Error('模拟创建失败') }
  })
  try {
    await page.click(start)
    await page.waitForSelector(choose('codex'))
    const select = dialog + ' select'
    const submit = dialog + ' [type=submit]'
    await page.click(choose('codex'))
    await page.select(select, 'other')
    await page.click(choose('harness'))
    assert.equal(await page.$eval(submit, el => el.disabled), true, 'switching to an unrelated directory requires an explicit choice')
    await page.select(select, ':custom')
    await page.type(dialog + ' input', '/private/dsh')
    await page.click(choose('codex'))
    assert.equal(await page.$eval(select, el => el.value), 'other')
    const summary = dialog + ' [data-testid="create-context"]'
    assert.match(await page.$eval(summary, el => el.innerText), /Studio alias.*Codex.*\/codex\/other/s)
    await page.click(choose('harness'))
    assert.equal(await page.$eval(dialog + ' input', el => el.value), '/private/dsh')
    await page.click(choose('codex'))
    await page.evaluate(() => { window.replaced = true; window.__dshClient.emit({type:'catalog/changed', backend:'codex'}) })
    await page.waitForFunction(selector => document.querySelector(selector)?.disabled, {}, submit)
    assert.deepEqual(await page.evaluate(() => window.calls), [])
    await page.select(select, 'other')
    await page.click(submit)
    await page.waitForSelector(dialog + ' [role=alert]')
    assert.deepEqual(await page.evaluate(() => window.calls), [{ backend: 'codex', workspaceId: 'other', cwd: '/replacement' }])
    assert.equal(await page.$eval(select, el => el.value), 'other')
    await page.keyboard.press('Escape')
    await page.waitForSelector(dialog, { hidden: true })
    assert.ok(await page.$eval(start, el => el === document.activeElement))
  } finally { await ctx.close() }
}

// Inspect rendered text (including translucent surfaces), target boxes and
// browser accessibility names, rather than checking the theme tokens alone.
function inspectWorkspace() {
  const errors = []
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, channel, i) => {
    const c = channel / 255
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)
  const area = document.querySelector('dialog[open]') || document.querySelector('.shell')
  const checks = new Set()
  let count = 0, targets = 0, minimum = Infinity
  for (const el of area.querySelectorAll('*')) {
    if (el.closest('.sr-only, svg, option, :disabled') ||
        !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const style = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height || rect.right <= 0 || rect.left >= innerWidth) continue
    const label = el.dataset.testid || el.className || el.parentElement.className + ' ' + el.tagName
    if (el.matches('button, select, input, summary, [role=button]')) {
      if (rect.height < 24 || rect.width < 24) errors.push([label, 'size', rect.width, rect.height])
      targets++
    }
    if (!el.matches('input, select') && ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue
    const foreground = el.matches('input:placeholder-shown') ? getComputedStyle(el, '::placeholder').color : style.color
    const layers = []
    for (let node = el; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor)
    const key = [label, style.fontSize, foreground, ...layers].join(' ')
    if (checks.has(key)) continue
    checks.add(key)
    if (parseFloat(style.fontSize) < 13) errors.push([label, 'font', style.fontSize])
    for (const color of ['white', ...layers]) {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
    }
    const bg = luminance()
    ctx.fillStyle = foreground
    ctx.fillRect(0, 0, 1, 1)
    const fg = luminance()
    const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
    if (ratio < 4.5) errors.push([label, 'contrast', ratio])
    minimum = Math.min(minimum, ratio)
    count++
  }
  if (area.scrollWidth > area.clientWidth + 1) errors.push(['overflow', area.scrollWidth, area.clientWidth])
  return { count, targets, minimum, errors }
}

export async function checkLateDirectory(browser, prepare) {
  const { page, ctx } = await prepare(browser, false, 'ready', false, () => {
    const client = window.__dshClient
    const list = client.listWorkspaces
    client.listWorkspaces = async () => (await list()).filter(item => item.backend !== 'codex' || window.hasFolders)
  })
  try {
    await page.click(start)
    await page.waitForSelector(choose('codex') + '[aria-pressed=true]')
    const field = dialog + ' input'
    await page.type(field, 'D:\\src\\manual')
    await page.evaluate(() => {
      window.hasFolders = true
      window.__dshClient.emit({ type: 'catalog/changed', backend: 'codex' })
    })
    await page.waitForSelector(dialog + ' option[value=other]')
    assert.equal(await page.$eval(dialog + ' select', el => el.value), ':custom')
    assert.equal(await page.$eval(field, el => el.value), 'D:\\src\\manual')
    assert.equal(await page.$eval(field, el => el === document.activeElement), true)
  } finally { await ctx.close() }
}

export async function checkWorkspaceAccess(browser, prepare) {
  const { page, ctx } = await prepare(browser, false, 'ready', false, () => {
    window.menus = []
    window.desktopChrome = { platform: 'win32', openMenu: async name => { window.menus.push(name) } }
  })
  try {
    const menu = '.desktop-menu-bar'
    await page.waitForSelector(menu)
    await page.waitForSelector(start)
    const labels = await page.$$eval(menu + ' [aria-haspopup=menu]', nodes => nodes.map(el => el.textContent))
    assert.deepEqual(labels, ['应用', '编辑', '视图', '连接', '帮助'])
    const search = '[data-testid=session-search]'
    await page.focus(search)
    const key = value => page.keyboard.press(value)
    await key('F10')
    assert.ok(await page.$eval('[data-testid=desktop-menu-file]', el =>
      el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2))
    for (const k of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown']) await key(k)
    assert.deepEqual(await page.evaluate(() => window.menus), ['connections'])
    await key('Escape')
    assert.ok(await page.$eval(search, el => el === document.activeElement))
    await page.type(search, 'missing-test')
    await page.waitForFunction(() => document.querySelector('.session-empty-state')?.innerText.includes('清除搜索'))
    await key('Escape')
    assert.ok(await page.$eval(search, el => !el.value && el === document.activeElement))
    const cdp = await page.createCDPSession()
    const roles = ['button', 'searchbox', 'textbox', 'combobox', 'menuitem', 'switch', 'dialog']
    const issues = []
    let minimum = Infinity, texts = 0, targets = 0, names = 0
    const check = async label => {
      await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve))
        await Promise.allSettled(document.getAnimations().filter(animation =>
          Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished))
      })
      const audit = await page.evaluate(inspectWorkspace)
      assert.ok(audit.count > 3 && audit.targets > 3)
      minimum = Math.min(minimum, audit.minimum)
      texts += audit.count
      targets += audit.targets
      if (audit.errors.length) issues.push([label, ...audit.errors])
      const { nodes } = await cdp.send('Accessibility.getFullAXTree')
      for (const node of nodes) {
        if (node.ignored || !roles.includes(node.role.value)) continue
        if (!node.name?.value.trim()) issues.push([label, 'unnamed', node.role.value])
        names++
      }
    }
    for (const [theme, width, scale] of [['light', 1440, 1], ['dark', 960, 1], ['light', 720, 2], ['dark', 720, 2]]) {
      await page.setViewport({ width, height: width === 720 ? 480 : 800, deviceScaleFactor: scale })
      await page.evaluate(mode => { document.documentElement.dataset.theme = mode }, theme)
      const label = theme + ' ' + width
      await check(label)
      assert.ok(await page.$eval('[data-testid=desktop-menu-help]', el => el.getBoundingClientRect().right <= innerWidth - 140))
      await page.click(start)
      await page.waitForSelector(choose('codex'))
      await check(label + ' dialog')
      await key('F10')
      assert.ok(await page.$eval(dialog, el => el.contains(document.activeElement)))
      await key('Escape')
      await page.waitForSelector(dialog, { hidden: true })
    }
    assert.deepEqual(issues, [], JSON.stringify(issues))
    assert.ok(names > 20)
    console.log('Workspace checks', { minimum, texts, targets, names })
  } finally { await ctx.close() }
}
