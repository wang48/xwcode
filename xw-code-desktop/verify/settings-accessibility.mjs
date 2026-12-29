// Loaded by computer-settings.mjs inside the same isolated browser fixture.
import assert from 'node:assert/strict'

function inspectSettings() {
  const errors = []
  let texts = 0, targets = 0, minimum = Infinity
  const rgb = value => (value.match(/[\d.]+/g) || []).map(Number)
  const luminance = color => color.slice(0, 3).reduce((sum, channel, i) => {
    const c = channel / 255
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  }, 0)
  function background(node) {
    const color = rgb(getComputedStyle(node).backgroundColor)
    const alpha = color[3] ?? 1
    if (alpha === 1 || !node.parentElement) return color
    return background(node.parentElement).map((c, i) => c * (1 - alpha) + color[i] * alpha)
  }
  const modal = document.querySelector('dialog[open]')
  const area = modal || document.body
  for (const node of area.querySelectorAll('*')) {
    if (!node.checkVisibility() || !node.getClientRects().length || node.closest('svg, option')) continue
    const label = node.id || node.textContent.trim().slice(0, 16) || node.tagName
    if (node.matches('button, select, input, summary') && !node.disabled) {
      const target = node.closest('label') || node
      const r = target.getBoundingClientRect()
      if (r.height < 32 || r.width < 32) errors.push([label, 'small hit target', r.width, r.height])
      targets++
    }
    if (!(node.matches('input:not([type=checkbox], [type=radio]), select') ||
      [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()))) continue
    const style = getComputedStyle(node)
    if (parseFloat(style.fontSize) < 14) errors.push([label, 'small type', style.fontSize])
    const fg = luminance(rgb(style.color)), bg = luminance(background(node))
    const contrast = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
    minimum = Math.min(minimum, contrast)
    if (contrast < 4.5) errors.push([label, 'contrast', contrast, style.color, background(node)])
    texts++
  }
  for (const node of document.querySelectorAll('main, .settings-sidebar, dialog[open], #invitation-body, .detail')) {
    if (node.scrollWidth > node.clientWidth + 1) errors.push([node.id || node.className || node.tagName, 'horizontal overflow', node.scrollWidth, node.clientWidth])
  }
  return { errors, minimum, texts, targets }
}

export async function verifySettingsAccessibility(page) {
  const cdp = await page.createCDPSession()
  const roles = ['button', 'switch', 'radio', 'combobox', 'textbox', 'searchbox', 'spinbutton', 'progressbar', 'DisclosureTriangle']
  let texts = 0, targets = 0, minimum = Infinity, names = 0
  const check = async label => {
    const result = await page.evaluate(inspectSettings)
    assert.deepEqual(result.errors, [], label + ' ' + JSON.stringify(result.errors))
    minimum = Math.min(minimum, result.minimum)
    texts += result.texts
    targets += result.targets
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    for (const node of nodes) {
      if (node.ignored || !roles.includes(node.role.value)) continue
      assert.ok(node.name?.value.trim(), label + ' unnamed ' + node.role.value)
      names++
    }
  }
  await page.evaluate(() => {
    fixture.server = { phase: 'stopped', network: { enabled: false, port: 8080 } }
    fixture.directory = { account: 'example@example.invalid', endpoint: 'https://server.invalid', hosts: [
      { name: 'Workstation', deviceId: 'test', section: 'hosts/test', online: false },
    ] }
    fixture.sharing = { computer: 'Studio', local: false, route: 'private', attached: true, localHost: { status: 'stopped' } }
  })
  for (const [width, scale, theme, font] of [[1024, 1, 'light', 100], [780, 1, 'dark', 100], [320, 2, 'light', 100], [390, 2, 'dark', 125], [780, 1, 'light', 200]]) {
    await page.setViewport({ width, height: scale === 1 ? 740 : 420, deviceScaleFactor: scale })
    await page.evaluate(({ theme, font }) => {
      document.documentElement.dataset.theme = theme
      document.documentElement.style.fontSize = font + '%'
    }, { theme, font })
    for (const section of ['hosts', 'use-computer', 'pairing', 'network', 'clients', 'tools', 'overview', 'about', 'hosts-setup']) {
      await page.evaluate(async section => {
        await navigatePage(section)
        await refresh()
        const panel = document.querySelector('[data-panel]:not([hidden])')
        panel.querySelectorAll('details').forEach(details => { details.open = true })
      }, section)
      const label = [section, width, theme, font].join(' ')
      await check(label)
      if (section === 'hosts') {
        await page.click('#add-host')
        await page.waitForSelector('#invitation-guide:not([hidden])')
        await page.click('#host-advanced summary')
        await check(label + ' invite')
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => document.activeElement.id === 'add-host')
        await page.click('[data-host-details="test"]')
        await page.click('#remove-host')
        await check(label + ' remove')
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => document.activeElement.id === 'remove-host')
      }
      if (section === 'clients') {
        await page.evaluate(async () => { fixture.clientFailure = true; await refreshClients() })
        assert.match(await page.$eval('#online-empty', node => node.innerText), /读取失败/)
        await check(label + ' error')
        await page.evaluate(async () => { fixture.clientFailure = false; await refreshClients() })
        assert.match(await page.$eval('#online-empty', node => node.innerText), /暂无在线设备/)
      }
      if (section === 'pairing') {
        assert.match(await page.$eval('#share-help', node => node.innerText), /开启本机登录服务/)
        await page.evaluate(() => { document.querySelector('#scan-status').textContent = '无法读取图片，请重试。' })
        await check(label + ' scan unavailable')
      }
      if (section === 'about') {
        for (const phase of ['checking', 'downloading', 'error', 'ready']) {
          await page.evaluate(phase => fixture.update({ phase, latestVersion: 'test', autoDownload: false, totalBytes: 100, downloadedBytes: 25 }), phase)
          await check(label + ' ' + phase)
        }
      }
    }
    await page.keyboard.down('Control')
    await page.keyboard.press('f')
    await page.keyboard.up('Control')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-search')
    assert.equal(await page.$eval('.search-field', node => getComputedStyle(node).outlineStyle), 'solid')
  }
  // Headless Chromium does not emulate the desktop window manager. Use an
  // explicit 2x page scale in addition to reflow and font-only resizing.
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
  await page.waitForFunction(() => visualViewport.scale === 2)
  await page.evaluate(() => navigatePage('hosts'))
  await check('200% page scale')
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
  await cdp.detach()
  assert.ok(minimum >= 4.5 && names > 0 && targets > 0)
  console.log('Native settings contrast, target size, accessible names and narrow layouts passed',
    { texts, targets, names, minimum: minimum.toFixed(2) })
}
