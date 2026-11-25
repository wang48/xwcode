import {spawn} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'

const input = "document.querySelector('[data-testid=composer-input]')"
const sendButton = "document.querySelector('[data-testid=composer-send]')"
const assistantCount = "Array.from(document.querySelectorAll('[data-role=assistant]')).filter(row => row.textContent.includes('REMOTE_CHAT_OK')).length"
const testText = ['Shared conversation from desktop', 'Shared conversation from phone']

async function selectThread(page, target) {
  const host = 'document.querySelector(' + JSON.stringify('[data-testid=host-item][data-host-id="' + target.hostId + '"]') + ')'
  await page.waitFor(host + ' && !' + host + '.disabled', 15000, 'online shared Host')
  await page.evaluate(host + '.click()')
  const session = 'document.querySelector(' + JSON.stringify('[data-testid=session-item][data-session-id="' + target.sessionId + '"]') + ')'
  await page.waitFor('Boolean(' + session + ')', 30000, 'shared thread in session list')
  await page.evaluate(session + '.click()')
  await page.waitFor(assistantCount + ' > 0 && ' + input + '?.checkVisibility()', 15000, 'shared session ready')
}

async function typeMessage(page, text) {
  await page.evaluate(input + '.focus()')
  await page.send('Input.insertText', {text})
}

async function sendDraft(page) {
  await page.waitFor(sendButton + '?.matches(":enabled")', 10000, 'draft ready to send')
  await page.evaluate(sendButton + '.click()')
}

async function verifySharedTurns(desktop, phone) {
  const baseline = await desktop.evaluate(assistantCount)
  await typeMessage(phone, testText[1])
  await typeMessage(desktop, testText[0])
  await sendDraft(desktop)
  // The loopback model delays this turn. The observing device retains its
  // draft and has neither a send action nor the initiating device's stop action.
  await phone.waitFor(sendButton + '?.disabled && ' + input + '.value === ' + JSON.stringify(testText[1])
    + " && !document.querySelector('[data-testid=composer-stop]')", 10000, 'phone observes desktop turn with draft intact')
  await phone.waitFor(assistantCount + ' > ' + baseline, 25000, 'desktop reply delivered to phone')
  await sendDraft(phone)
  for (const page of [desktop, phone]) {
    await page.waitFor(assistantCount + ' === ' + (baseline + 2), 25000, 'both replies on the same thread')
    for (const text of testText) {
      await page.waitFor("Array.from(document.querySelectorAll('[data-role=user]')).filter(row => row.textContent.includes(" + JSON.stringify(text) + ')).length === 1', 10000, 'shared prompt displayed once')
    }
  }
}

export async function verifySharedCodex({desktop, target, credentials, Cdp, sidebarOnly = false}) {
  const url = await desktop.evaluate('location.origin')
  const profile = path.join(path.dirname(process.env.CODEX_HOME), 'second-browser')
  const child = spawn(process.env.DSH_VERIFY_PEER_BROWSER, [
    '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--disable-background-networking',
    '--user-data-dir=' + profile, url,
  ], {windowsHide:true, stdio:'ignore'})
  let startError
  child.once('error', error => { startError = error })
  let phone
  try {
    const deadline = Date.now() + 20000
    while (Date.now() < deadline && !phone) {
      if (startError) throw startError
      const port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split(/\r?\n/)[0]
      if (port) {
        const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json()).catch(() => [])
        const app = pages.find(page => page.type === 'page' && page.url.startsWith(url + '/'))
        if (app) phone = await Cdp.connect(app.webSocketDebuggerUrl)
      }
      if (!phone) await sleep(200)
    }
    if (!phone) throw new Error('Second browser did not open the verification console')
    await phone.send('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:2, mobile:true})
    await phone.waitFor('!!window.__dshClient', 10000, 'phone client loaded')
    await phone.evaluate('window.__dshClient.login(' + JSON.stringify({email:credentials.account, password:credentials.password}) + ').then(() => true)')
    await phone.send('Page.reload')
    await Promise.all([selectThread(desktop, target), selectThread(phone, target)])
    const device = "JSON.parse(localStorage.getItem('dshRemote.identity.v1')).deviceId"
    if (await phone.evaluate(device) === await desktop.evaluate(device)) throw new Error('Devices must have independent identities')
    if (sidebarOnly) {
      const {verifyExternalCatalog} = await import('./external-catalog.mjs')
      await verifyExternalCatalog(desktop, target.sessionId)
    } else {
      await verifySharedTurns(desktop, phone)
      const {verifyNativeResumeAfterRemote} = await import('./external-catalog.mjs')
      await verifyNativeResumeAfterRemote(target.sessionId)
    }
    const draft = 'Keep typing here while another DSH session appears'
    await typeMessage(desktop, draft)
    // Only the independent phone client calls the Host. Read DOM state on the
    // observer so that clicking a row or focusing the window cannot hide a failure.
    const sessionId = await phone.evaluate('window.__dshClient.createSession('
      + JSON.stringify({cwd:process.env.DSH_HOME}) + ').then(session => session.sessionId)')
    const row = 'document.querySelector('
      + JSON.stringify('[data-testid=session-item][data-backend=harness][data-session-id="' + sessionId + '"]') + ')'
    await desktop.waitFor('Boolean(' + row + ')', 25000, 'idle desktop lists the DSH conversation created by the phone')
    const current = await desktop.evaluate("document.querySelector('[data-testid=session-item][aria-current=true]')?.dataset.sessionId")
    if (current !== target.sessionId || await desktop.evaluate(input + '.value') !== draft) {
      throw new Error('A new DSH conversation from another device disturbed the selection or draft')
    }
    console.log('PASS  new DSH session from another device appeared in the idle desktop sidebar; Codex draft preserved')
    await phone.send('Page.bringToFront')
    await phone.evaluate("document.querySelector('[data-testid=back-button]').click()")
    await phone.waitFor("!!document.querySelector('[data-testid=sessions-screen]')", 5000, 'phone viewing its conversation list')
    const fromDesktop = await desktop.evaluate('window.__dshClient.createSession('
      + JSON.stringify({cwd:process.env.DSH_HOME}) + ').then(session => session.sessionId)')
    const phoneRow = '[data-testid=sessions-screen] [data-session-id="' + fromDesktop + '"]'
    await phone.waitFor('document.querySelector(' + JSON.stringify(phoneRow) + ')?.checkVisibility()', 25000,
      'idle phone lists a DSH conversation created on the desktop')
    console.log('PASS  phone conversation list updates without a tap')
  } finally {
    if (phone) await phone.send('Browser.close').catch(() => {})
    phone?.close()
    child.kill()
  }
}
