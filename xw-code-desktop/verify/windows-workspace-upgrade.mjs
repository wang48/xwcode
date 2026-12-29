// Exercise real version-to-version profile migration without running an
// installer or touching the everyday profile. Both builds must be unpacked.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

export async function verifyWorkspaceUpgrade({ startElectron, getFreePort, Cdp, sleep, waitForExit, settingsView }) {
  const previous = process.env.DSH_DESKTOP_VERIFY_PREVIOUS_EXE
  const candidate = process.env.DSH_DESKTOP_VERIFY_EXE
  assert.equal(process.platform, 'win32')
  for (const binary of [previous, candidate]) {
    assert.ok(binary && path.isAbsolute(binary) && path.basename(binary) === 'XW Code.exe')
    assert.ok(fs.existsSync(path.join(path.dirname(binary), 'resources', 'app.asar')))
  }
  assert.notEqual(fs.realpathSync(previous), fs.realpathSync(candidate))
  for (const running of [true, false]) {
    const profile = fs.mkdtempSync(path.join(import.meta.dirname, '.userdata-upgrade-'))
    const read = name => JSON.parse(fs.readFileSync(path.join(profile, name + '.json'), 'utf8'))
    const webPort = await getFreePort()
    let device, login, clientDevice
    for (const binary of [previous, candidate]) {
      const first = binary === previous
      const port = await getFreePort()
      const child = startElectron(profile, port, [], undefined, binary)
      let page, manager
      try {
        const origin = 'http://127.0.0.1:' + webPort
        console.log((first ? 'baseline' : 'candidate') + (running ? ' running' : ' stopped'))
        const findPage = async prefix => {
          const until = Date.now() + 60000
          while (child.exitCode === null && Date.now() < until) {
            const list = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json()).catch(() => [])
            const target = list.find(p => p.type === 'page' && p.url.startsWith(prefix) && !p.url.includes('server-manager'))
            if (target) return Cdp.connect(target.webSocketDebuggerUrl)
            await sleep(200)
          }
          throw new Error('Missing desktop workspace ' + prefix)
        }
        page = await findPage(first || !running ? 'file:' : origin + '/')
        if (first) {
          await page.waitFor('!!window.desktopSettings?.open', 15000, 'old desktop home')
          await page.evaluate("window.desktopSettings.open('network')")
          manager = await settingsView(port, 'network')
          await manager.waitFor("document.querySelector('#save:enabled')?.checkVisibility()", 10000, 'old setup form')
          await manager.evaluate("document.getElementById('port').value = " + webPort + "; document.getElementById('save').click()")
          await manager.waitFor("document.getElementById('server-switch').checked && !document.getElementById('server-switch').disabled",
            60000, 'baseline service running')
          const state = read('desktop-status')
          assert.equal(state.url, origin)
          assert.ok(state.hostOnline && state.hostDeviceId)
          device = state.hostDeviceId
          login = read('credentials')
          if (running) {
            // Opening the old workspace enrolls the browser. A fresh automatic
            // login after the upgrade would otherwise also look connected.
            await manager.evaluate('setTimeout(() => window.desktopShell.openConsole(), 50); true')
            manager.close()
            manager = undefined
            page.close()
            page = await findPage(origin + '/')
            await page.waitFor("location.protocol === 'http:' && window.__dshClient?.getState() === 'connected'",
              45000, 'baseline local workspace signed in and connected')
            clientDevice = await page.evaluate('window.__dshClient.getDeviceId()')
            assert.ok(clientDevice && await page.evaluate('window.__dshClient.getAccount()?.account') === login.account,
              'baseline browser login missing')
          } else await manager.evaluate('window.desktopShell.toggleServer(false)')
        } else {
          if (running) {
            await page.waitFor("window.__dshClient?.getState()==='connected'", 45000, 'same workspace connected without login')
            const state = read('desktop-status')
            assert.equal(state.url, origin)
            assert.ok(state.hostOnline && state.hostDeviceId === device, 'device identity changed')
            assert.equal(await page.evaluate('window.__dshClient.getDeviceId()'), clientDevice, 'browser device identity changed')
            assert.equal(await page.evaluate('window.__dshClient.getAccount()?.account'), login.account, 'browser account changed')
          } else {
            await page.waitFor("!!document.querySelector('[data-testid=start-this-computer]:enabled')", 20000, 'stopped workspace ready')
            assert.equal(read('desktop-status').phase, 'stopped')
          }
          const restored = read('credentials')
          assert.ok(restored.account === login.account && restored.password === login.password, 'local login changed')
          assert.equal(read('network').port, webPort)
          assert.equal(read('resume.backup').running, running)
        }
        await page.evaluate('setTimeout(() => window.desktopShell.quitApp(), 50); true')
        assert.equal((await waitForExit(child, 30000)).timedOut, false)
        assert.equal(read('resume').running, running)
      } finally {
        manager?.close()
        page?.close()
        if (child.exitCode === null) child.kill()
      }
    }
    console.log('PASS version migration retained ' + (running ? 'the running service, login, port and device' : 'an explicit stop and saved login'))
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}
