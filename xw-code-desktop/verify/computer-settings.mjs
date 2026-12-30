// Run with node verify/computer-settings.mjs after installing xw-code-web's
// dev dependencies. Only the static settings document and a fake IPC bridge
// are loaded. No desktop process, login, profile, credential or Host required.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { verifySettingsAccessibility } from './settings-accessibility.mjs'
const puppeteer = createRequire(new URL('../../xw-code-web/package.json', import.meta.url))('puppeteer-core')
const browser = await puppeteer.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
})
try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1100, height: 870 })
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  page.on('console', message => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) errors.push(message.text())
  })
  await page.setRequestInterception(true)
  page.on('request', request => request.url().startsWith('file:') ? request.continue() : request.abort())
  await page.evaluateOnNewDocument(() => {
    const start = new URLSearchParams(location.search).get('section') || 'hosts'
    const localHost = { status: 'ready', current: true, direct: true, backends: ['codex', 'claude'] }
    const fixture = window.fixture = {
      sharing: { computer: 'Studio', route: 'direct', attached: true, localHost,
        claudeDesktop: { section: 'hosts', enabled: true, localOnly: true, mode: 'read', canRequestText: true, catalog: { count: 2 } } },
      directory: start === 'invite' ? { endpoint: 'https://workspace.invalid', account: 'test@example.invalid', hosts: [] }
        : { endpoint: '', hosts: [] },
      actions: [],
    }
    window.desktopSettingsView = { embedded: true, currentSection: () => start, selectSection() {} }
    window.desktopShell = {
      onSettingsSection() {}, onUpdateState: cb => { fixture.update = cb; return () => {} },
      getUpdateState: async () => ({ phase: 'idle', autoDownload: false }),
      getAboutInfo: async () => ({ version: '0.1.0-test', license: 'MIT' }),
      getClientConnections: async () => {
        if (fixture.clientFailure) throw new Error('模拟读取失败')
        return { online: [], history: [] }
      },
      getServerInfo: async () => ({ phase: 'stopped', localHost: true, localHostStatus: localHost.status, addresses: [],
        urls: [], network: { enabled: false, port: 8080 }, ...fixture.server }),
      serviceHealth: async () => ({ target: fixture.directory.endpoint, connection: !fixture.failure, web: true, server: true }),
      getHostSharing: async () => {
        if (fixture.sharingFailure) throw new Error('模拟读取失败')
        return structuredClone(fixture.sharing)
      },
      getManagedHosts: async () => {
        if (fixture.delay) await new Promise(resolve => { fixture.resolveDirectory = resolve })
        if (fixture.failure) throw new Error('目录请求失败')
        return structuredClone(fixture.directory)
      },
      openThisComputer: async () => fixture.actions.push('local'),
      returnHome: async () => fixture.actions.push('return-home'),
      openManagedComputer: async (section, action) => fixture.actions.push([section, action]),
      changeHostSharing: async (action, target) => { fixture.actions.push([action, target]); return false },
      setClaudeDesktop: async action => { fixture.actions.push(action); return false },
      retryHost: async () => fixture.actions.push('retry'),
      getServerEndpoints: async () => ({ saved: [] }),
    }
  })
  const visible = id => page.$eval('#' + id, node => node.checkVisibility())
  const read = id => page.$eval('#' + id, node => node.innerText)
  const click = async id => { assert.ok(await visible(id), id); await page.click('#' + id) }
  const update = async fn => {
    await page.evaluate(fn)
    await page.evaluate(() => Promise.all([refreshManagedHosts(), refresh()]))
    assert.deepEqual(errors, [])
  }
  await page.goto(new URL('../src/server-manager.html', import.meta.url).href)
  assert.deepEqual(errors, [])
  assert.equal(await visible('open-own-computer'), true, 'direct workspace keeps the local entry visible')
  assert.match(await read('own-computer-route'), /正在使用/)
  assert.match(await read('sharing-state'), /未共享/)
  assert.match(await read('claude-desktop'), /仅查看/)
  assert.match(await read('claude-desktop'), /仅本机.*不能发送消息/)
  assert.match(await read('claude-desktop'), /2 条/)
  await click('enable-claude-text')
  assert.equal(await read('claude-desktop-status'), '仅查看', 'cancelled text upgrade leaves read-only access')
  await update(() => { fixture.sharing.claudeDesktop.canRequestText = false })
  assert.equal(await visible('enable-claude-text'), false)
  assert.match(await read('claude-desktop-scope'), /CLI.*重启 XW Code/)
  assert.doesNotMatch(await read('claude-desktop'), /停用.*重新启用/)
  assert.deepEqual(await page.evaluate(() => fixture.actions), ['text'])
  await update(() => { fixture.sharing.claudeDesktop.canRequestText = true })
  assert.doesNotMatch(await read('claude-desktop-scope'), /重启 XW Code/)
  console.log('Claude read-only fallback explains CLI recovery without toggling sharing')
  await click('open-own-computer')
  assert.deepEqual(await page.evaluate(() => fixture.actions), ['text', 'local'])
  console.log('Local Host and Claude access work without a signed-in directory')
  for (const [entry, title] of [['host-server-login', '通过已有账号共享'], ['manage-endpoints', '从这台电脑连接其他设备']]) {
    await click(entry)
    assert.equal(await read('page-title'), title)
    assert.equal(await visible('endpoint-url'), true)
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => document.activeElement.id), entry)
    assert.deepEqual(await page.evaluate(() => fixture.actions), ['text', 'local'])
  }
  await update(() => {
    fixture.sharing.localHost.current = fixture.sharing.localHost.direct = false
    fixture.sharing.canJoin = true
    fixture.directory = { endpoint: 'https://remote.invalid', account: 'test@example.invalid', hosts: [] }
  })
  assert.match(await read('managed-host-message'), /还没有其他电脑/)
  await page.setViewport({ width: 360, height: 400 })
  await click('add-host')
  await page.waitForSelector('#add-host-dialog[open]')
  const isVisibleTarget = selector => page.$eval(selector, node => {
    const r = node.getBoundingClientRect()
    return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth &&
      node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  })
  assert.equal(await page.evaluate(() => {
    const btn = [...document.querySelectorAll('#add-host-dialog button')].find(b => /关闭|返回/.test(b.innerText))
    return !!btn?.checkVisibility()
  }), true, 'a visible close or back action remains discoverable on the invitation')
  const focusRestored = async () => {
    await page.waitForFunction(() => document.activeElement.id === 'add-host' && !document.querySelector('#add-host-dialog').open)
    assert.ok(await isVisibleTarget('#add-host'), 'restored add button must be on screen')
  }
  assert.equal(await page.evaluate(() => document.activeElement.id), 'dismiss-add-host')
  assert.ok(await isVisibleTarget('#dismiss-add-host'))
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'other-address')
  await page.keyboard.press('Escape')
  await focusRestored()
  await page.keyboard.press('Space')
  await page.waitForSelector('#invitation-guide:not([hidden])')
  await page.keyboard.press('Enter')
  await focusRestored()
  await page.keyboard.press('Enter')
  await page.waitForSelector('#invitation-guide:not([hidden])')
  await page.click('#host-advanced summary')
  await page.evaluate(() => document.getElementById('copy-host-command').focus())
  assert.ok(await isVisibleTarget('#dismiss-add-host'), 'command instructions cannot conceal the close control')
  assert.ok(await isVisibleTarget('#close-add-host'))
  await click('dismiss-add-host')
  await focusRestored()
  await page.evaluate(() => { fixture.delay = true })
  await page.keyboard.press('Space')
  await page.waitForFunction(() => !!fixture.resolveDirectory)
  assert.match(await read('invitation-status'), /正在核对/)
  assert.equal(await visible('invitation-guide'), false)
  await page.evaluate(() => { fixture.delay = false; fixture.failure = true; fixture.resolveDirectory() })
  await page.waitForSelector('#retry-invitation:not([hidden])')
  assert.match(await read('invitation-status'), /目录请求失败/)
  await page.evaluate(() => { fixture.failure = false })
  await click('retry-invitation')
  await page.waitForSelector('#invitation-guide:not([hidden])')
  await click('close-add-host')
  await focusRestored()
  console.log('Invitation keeps a visible close button and restores keyboard focus after success or failure')
  await page.setViewport({ width: 1100, height: 870 })
  await click('share-computer')
  assert.equal(await visible('open-own-computer'), false)
  assert.equal(await visible('claude-desktop'), false)
  assert.match(await read('join-identity'), /test@example.invalid/)
  assert.deepEqual(await page.evaluate(() => fixture.actions), ['text', 'local'], 'entering the wizard requests no access')
  await click('share-computer')
  assert.match(await read('message'), /已取消/)
  assert.deepEqual(await page.evaluate(() => fixture.actions.at(-1)),
    ['join', { endpoint: 'https://remote.invalid', account: 'test@example.invalid' }])
  await click('join-back')
  assert.match(await read('sharing-state'), /未共享/)
  assert.equal(await visible('stop-sharing'), false)
  await update(() => {
    fixture.failure = true
    fixture.sharing.target = { id: 'binding', endpoint: fixture.directory.endpoint, account: fixture.directory.account,
      enabled: true, status: 'error', online: false }
    fixture.sharing.localHost.current = fixture.sharing.localHost.direct = true
    fixture.sharing.claudeDesktop = { section: 'hosts', enabled: true, mode: 'text', localOnly: false, catalog: { count: 3 } }
  })
  assert.match(await read('own-computer-route'), /正在使用.*已就绪/)
  assert.match(await read('sharing-state'), /已允许远程访问.*未上线/)
  assert.match(await read('managed-host-message'), /目录请求失败/)
  assert.match(await read('managed-host-scope'), /登录地址无法访问/)
  assert.match(await read('claude-desktop'), /共享期间.*不能新建会话.*使用工具/)
  assert.equal(await visible('enable-claude-text'), false)
  await click('retry-sharing')
  await click('open-own-computer')
  assert.deepEqual(await page.evaluate(() => fixture.actions.slice(-2)), ['retry', 'local'])
  await click('stop-sharing')
  assert.deepEqual(await page.evaluate(() => fixture.actions.at(-1)), ['stop', {
    id: 'binding', endpoint: 'https://remote.invalid', account: 'test@example.invalid',
  }], 'stopping uses the paired identity even if the workspace is unavailable')
  assert.equal(await visible('stop-sharing'), true, 'cancellation does not mark sharing as stopped')
  await update(() => {
    fixture.sharing.target.enabled = false
    fixture.sharing.claudeDesktop.localOnly = true
  })
  assert.match(await read('sharing-computer'), /已停止共享/)
  assert.equal(await visible('host-server-login'), true)
  assert.equal(await visible('share-computer'), false)
  await click('open-own-computer')
  assert.equal(await page.evaluate(() => fixture.actions.at(-1)), 'local')
  await update(() => { fixture.failure = false })
  assert.equal(await read('share-computer'), '恢复共享')
  assert.doesNotMatch(await read('managed-host-message'), /失败/)
  await update(() => {
    fixture.directory.account = 'other@example.invalid'
  })
  assert.equal(await visible('share-computer'), false)
  assert.match(await read('sharing-target'), /test@example.invalid/)
  assert.match(await read('managed-host-account'), /other@example.invalid/)
  await update(() => {
    fixture.directory.account = 'test@example.invalid'
    Object.assign(fixture.sharing.target, { enabled: true, status: 'ready', issue: '正在自动重连' })
  })
  assert.match(await read('sharing-state'), /自动重连/)
  assert.equal(await visible('retry-sharing'), false, 'a reconnecting Host must not prompt a restart')
  assert.equal(await visible('refresh-sharing'), true)
  console.log('Consent cancellation and server failure leave local access independent')

  await update(() => {
    Object.assign(fixture.sharing.localHost, { current: false, direct: false })
    Object.assign(fixture.sharing.target, { enabled: true, status: 'ready', online: true, issue: undefined })
    Object.assign(fixture.directory, {
      activeHostId: 'studio', thisHostId: 'studio', hosts: [
        { section: 'hosts/studio', name: 'Studio', deviceId: 'studio', online: true, connection: 'connected' },
        { section: 'hosts/laptop', name: 'Laptop', deviceId: 'laptop', online: false, connection: 'disconnected' },
      ],
    })
  })
  assert.doesNotMatch(await read('managed-host-list'), /Studio/)
  assert.equal(await visible('refresh-sharing'), false)
  assert.match(await read('managed-host-list'), /离线/)
  assert.match(await read('own-computer-route'), /正在通过账号使用/)
  await click('open-own-computer')
  assert.equal(await page.evaluate(() => fixture.actions.at(-1)), 'local', 'paired device uses the independent local route')
  await page.click('[data-host-details="laptop"]')
  assert.equal(await visible('recheck-host'), true)
  assert.equal(await visible('managed-connect'), false)
  assert.match(await read('managed-host-detail-status'), /目标电脑离线/)
  await page.evaluate(() => Object.assign(fixture.directory.hosts[1], { online: true, connection: 'connecting' }))
  await click('recheck-host')
  assert.match(await read('managed-host-properties'), /连接中/)
  assert.equal(await visible('managed-connect'), false)
  await update(() => { fixture.directory.hosts[1].connection = 'error' })
  assert.equal(await read('managed-connect'), '重试连接')
  await update(() => { fixture.directory.hosts[1].connection = 'connected' })
  assert.equal(await read('managed-connect'), '切换到这台电脑')
  await click('managed-connect')
  assert.deepEqual(await page.evaluate(() => fixture.actions.at(-1)), ['hosts/laptop', 'connect'])
  await update(() => { fixture.directory.activeHostId = 'laptop' })
  assert.match(await read('managed-host-properties'), /正在使用/)
  assert.equal(await visible('managed-connect'), false)
  await click('host-back')
  assert.equal(await page.evaluate(() => document.activeElement.dataset.hostDetails), 'laptop')
  await update(() => {
    Object.assign(fixture.sharing, { route: 'running', local: true, canJoin: false, target: null, localOnline: true })
    fixture.server = { phase: 'ready', url: 'http://127.0.0.1', urls: ['http://192.168.1.5'], setupAddresses: ['192.168.1.5'],
      network: { enabled: true, port: 8080 } }
    fixture.sharing.claudeDesktop.localOnly = false
  })
  assert.match(await read('sharing-computer'), /允许局域网登录/)
  assert.equal(await visible('manage-lan'), true)
  assert.equal(await visible('connect-phone'), true)
  await click('open-own-computer')
  assert.deepEqual(await page.evaluate(() => fixture.actions.at(-1)), ['hosts/studio', 'connect'])
  await click('own-computer-details')
  assert.equal(await read('managed-host-name'), 'Studio')
  await click('host-back')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'own-computer-details')
  console.log('Remote offline, retry, connection and same-page switching use distinct actions')

  await update(() => { fixture.sharingFailure = true })
  assert.match(await read('sharing-state'), /无法读取/)
  assert.equal(await visible('share-computer'), false)
  assert.equal(await visible('open-own-computer'), true)
  await page.evaluate(() => { fixture.sharingFailure = false })
  await click('refresh-sharing')
  assert.equal(await visible('refresh-sharing'), false)
  for (const [width, theme] of [[390, 'light'], [720, 'dark'], [1080, 'light']]) {
    await page.setViewport({ width, height: 780 })
    await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
    await page.evaluate(() => { document.querySelector('main').scrollTop = 0 })
    assert.equal(await page.evaluate(() => {
      const main = document.querySelector('main')
      return main.scrollWidth <= main.clientWidth && document.documentElement.scrollWidth <= innerWidth
    }), true, 'settings layout fits ' + width)
  }
  await update(() => {
    Object.assign(fixture.sharing.localHost, { status: 'error' })
    fixture.sharing.claudeDesktop = null
    fixture.server.hostOnline = false
    fixture.sharing.localOnline = false
  })
  assert.match(await read('own-computer-route'), /启动失败/)
  assert.equal(await read('open-own-computer'), '重试打开')
  assert.match(await read('sharing-state'), /尚未上线/)
  assert.equal(await visible('claude-desktop'), false)
  await click('open-own-computer')
  assert.equal(await page.evaluate(() => fixture.actions.at(-1)), 'local', 'a stale online listing cannot mask a failed Host')
  assert.deepEqual(errors, [])
  console.log('Settings recover from bridge failures and fit narrow or wide layouts')
  await verifySettingsAccessibility(page)
  for (const action of ['dismiss-add-host', 'close-add-host', 'Escape']) {
    // Real desktop entry from HostPicker loads a fresh Settings document,
    // with no previous visit to the native computer list.
    await page.goto(new URL('../src/server-manager.html?section=invite', import.meta.url).href)
    await page.waitForSelector('#invitation-guide:not([hidden])')
    assert.equal(await read('close-add-host'), '返回工作区')
    if (action === 'Escape') await page.keyboard.press('Escape')
    else await click(action)
    await page.waitForFunction(() => fixture.actions.length > 0)
    assert.deepEqual(await page.evaluate(() => fixture.actions), ['return-home'])
  }
  console.log('Invitations opened directly from the workspace request one return for each exit')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
