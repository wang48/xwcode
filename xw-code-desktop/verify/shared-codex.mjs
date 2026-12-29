import {spawn} from 'node:child_process'
import {readFile, readdir} from 'node:fs/promises'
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

async function pressEnter(page) {
  await page.evaluate(input + '.focus()')
  const enter = {key:'Enter', code:'Enter', windowsVirtualKeyCode:13}
  await page.send('Input.dispatchKeyEvent', {type:'rawKeyDown', ...enter})
  await page.send('Input.dispatchKeyEvent', {type:'keyUp', ...enter})
}

async function verifySharedTurns(desktop, phone) {
  const baseline = await desktop.evaluate(assistantCount)
  await typeMessage(phone, testText[1])
  await typeMessage(desktop, testText[0])
  await sendDraft(desktop)
  // Watching an active turn and typing a draft must not take it over.
  await phone.waitFor(sendButton + '?.matches(":enabled") && ' + input + '.value === ' + JSON.stringify(testText[1]),
    10000, 'phone observes desktop turn with draft intact')
  await phone.waitFor(assistantCount + ' > ' + baseline, 25000, 'desktop reply delivered to phone')
  await sendDraft(phone)
  for (const page of [desktop, phone]) {
    await page.waitFor(assistantCount + ' === ' + (baseline + 2), 25000, 'both replies on the same thread')
    for (const text of testText) {
      await page.waitFor("Array.from(document.querySelectorAll('[data-role=user]')).filter(row => row.textContent.includes(" + JSON.stringify(text) + ')).length === 1', 10000, 'shared prompt displayed once')
    }
  }
}

async function verifySharedControl(desktop, phone, target, {endpoint, profile}) {
  const {default: WebSocket} = await import('../resources/server/node_modules/ws/wrapper.mjs')
  const directories = (await readdir(profile)).filter(name => name.startsWith('codex-control-'))
  if (directories.length !== 1) throw new Error('Expected a single live shared Codex service')
  const token = (await readFile(path.join(profile, directories[0], 'token'), 'utf8')).trim()
  const terminal = new WebSocket(endpoint, {headers:{authorization:'Bearer ' + token}})
  const threadId = target.sessionId.slice('codex:'.length)
  const events = []
  let seq = 0
  async function rpc(method, params) {
    const id = ++seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { terminal.off('message', receive); reject(new Error(method + ' timeout')) }, 10000)
      function receive(data) {
        const value = JSON.parse(data)
        if (value.id !== id) return
        clearTimeout(timer)
        terminal.off('message', receive)
        if (value.error) reject(new Error(method + ': ' + value.error.message))
        else resolve(value.result)
      }
      terminal.on('message', receive)
      terminal.send(JSON.stringify({id, method, params}))
    })
  }
  const once = text => `[...document.querySelectorAll('[data-role=user]')].filter(e => e.textContent.includes(${JSON.stringify(text)})).length === 1`
  const partial = `(() => {
    const latest = [...document.querySelectorAll('[data-role=assistant]')].at(-1)?.textContent || ''
    return latest.includes('SHARED_PARTIAL') && !latest.includes('REMOTE_CHAT_OK')
  })()`
  function startedTurns() {
    return new Set(events.filter(e => e.method === 'turn/started' && e.params.threadId === threadId).map(e => e.params.turn.id))
  }
  async function waitForCompletion(id) {
    const deadline = Date.now() + 45000
    while (!events.some(e => e.method === 'turn/completed' && e.params.turn.id === id)) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for native completion: ' + id)
      await sleep(100)
    }
  }
  async function assertSavedInTurn(turnId, prompts) {
    const {thread} = await rpc('thread/read', {threadId,includeTurns:true})
    for (const prompt of prompts) {
      const matching = thread.turns.flatMap(t => t.items.filter(item => item.type === 'userMessage' &&
        item.content?.some(entry => entry.text === prompt)).map(() => t.id))
      if (matching.length !== 1 || matching[0] !== turnId) {
        throw new Error('Expected exactly one native user message in the same turn: ' + prompt + ' ' + JSON.stringify(matching))
      }
    }
  }
  try {
    await new Promise((resolve,reject) => { terminal.once('open',resolve); terminal.once('error',reject) })
    terminal.on('message', frame => { const value = JSON.parse(frame); if (value.method) events.push(value) })
    await rpc('initialize', {clientInfo:{name:'terminal-probe',version:'1'},capabilities:{experimentalApi:true}})
    terminal.send(JSON.stringify({method:'initialized'}))
    await rpc('thread/resume',{threadId,excludeTurns:true})
    await Promise.all([typeMessage(phone, testText[1]), typeMessage(desktop, testText[0])])
    if (startedTurns().size !== 0) throw new Error('Typing started a native turn')
    await Promise.all([desktop, phone].map(page => page.waitFor(sendButton + '?.matches(":enabled")', 10000, 'both drafts ready')))
    await Promise.all([pressEnter(desktop), phone.evaluate(sendButton + '.click()')])
    for (const page of [desktop, phone]) {
      for (const prompt of testText) await page.waitFor(once(prompt), 45000, 'simultaneous submissions rendered once: ' + prompt)
    }
    const first = [...startedTurns()]
    if (first.length !== 1) throw new Error('Concurrent sends started ' + first.length + ' native turns')
    await waitForCompletion(first[0])
    await assertSavedInTurn(first[0], testText)
    const prompt = 'Shared turn from terminal'
    const {turn} = await rpc('turn/start', {threadId,input:[{type:'text',text:prompt}]})
    await Promise.all([desktop, phone].map(page => page.waitFor(once(prompt) + ' && ' + partial, 16000, 'live terminal turn reaches each XW screen')))
    const additional = 'Additional instruction from phone during terminal turn'
    await typeMessage(phone, additional)
    await sendDraft(phone)
    await Promise.all([desktop, phone].map(page => page.waitFor(once(additional), 30000, 'steering message appears once on each XW screen')))
    await waitForCompletion(turn.id)
    await assertSavedInTurn(turn.id, [prompt, additional])
    if (startedTurns().size !== 2) throw new Error('Steering started another native turn')
    const nextPrompt = 'Shared turn from terminal for interruption'
    const {turn: nextTurn} = await rpc('turn/start', {threadId,input:[{type:'text',text:nextPrompt}]})
    const stopButton = "document.querySelector('[data-testid=composer-stop]')"
    await desktop.waitFor(once(nextPrompt) + ' && ' + partial + ' && ' + stopButton + '?.matches(":enabled")', 16000, 'desktop can stop the terminal turn')
    await typeMessage(desktop, 'keep this unsent draft')
    await desktop.waitFor(stopButton + '?.matches(":enabled") && ' + sendButton + '?.matches(":enabled")', 5000, 'stop remains available next to draft send')
    await desktop.evaluate(stopButton + '.click()')
    await waitForCompletion(nextTurn.id)
    await desktop.waitFor('!' + stopButton + ' && ' + sendButton + '?.matches(":enabled")', 5000, 'external completion restores send without a stop button')
    const completion = events.find(e => e.method === 'turn/completed' && e.params.turn.id === nextTurn.id)
    if (completion.params.turn.status !== 'interrupted' || await desktop.evaluate(input + '.value') !== 'keep this unsent draft') {
      throw new Error('Desktop stop did not interrupt the observed turn while keeping its draft')
    }
    // Finish the fixture after proving the interrupted turn kept its draft.
    // Otherwise the native close guard correctly waits for a user forever.
    await desktop.evaluate(input + '.select()')
    for (const type of ['rawKeyDown', 'keyUp']) await desktop.send('Input.dispatchKeyEvent', {
      type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8,
    })
    await desktop.waitFor(input + "?.value === ''", 5000, 'fixture draft cleared before quit')
    console.log('PASS  shared desktop and phone input, terminal steering and cross-device interruption with an unsent draft')
  } finally { terminal.close() }
}

export async function verifySharedCodex({desktop, target, credentials, Cdp, sidebarOnly = false, shared}) {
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
    await phone.send('Emulation.setTouchEmulationEnabled', {enabled:true})
    await phone.waitFor('!!window.__dshClient', 10000, 'phone client loaded')
    await phone.evaluate('window.__dshClient.login(' + JSON.stringify({email:credentials.account, password:credentials.password}) + ').then(() => true)')
    await phone.send('Page.reload')
    await Promise.all([selectThread(desktop, target), selectThread(phone, target)])
    const device = "JSON.parse(localStorage.getItem('dshRemote.identity.v1')).deviceId"
    if (await phone.evaluate(device) === await desktop.evaluate(device)) throw new Error('Devices must have independent identities')
    if (shared) return await verifySharedControl(desktop, phone, target, shared)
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
