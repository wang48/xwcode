import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

export async function withNativeCodex(binary, verify, {env = process.env, experimentalApi = true} = {}) {
  const child = spawn(binary, ['app-server'], {env, stdio:['pipe', 'pipe', 'ignore'], windowsHide:true})
  const lines = createInterface({input:child.stdout})
  const request = (id, method, params) => new Promise((resolve,reject) => {
    const receive = line => {
      const response = JSON.parse(line)
      if (response.id !== id) return
      clearTimeout(timeout)
      lines.off('line', receive)
      if (response.error) reject(new Error(response.error.message))
      else resolve(response.result)
    }
    const timeout = setTimeout(() => { lines.off('line', receive); reject(new Error(method + ' timed out')) }, 15000)
    lines.on('line', receive)
    child.stdin.write(JSON.stringify({id,method,params})+'\n')
  })
  try {
    await request(1,'initialize',{clientInfo:{name:'catalog-test',version:'1'},capabilities:{experimentalApi}})
    child.stdin.write('{"method":"initialized"}\n')
    return await verify(request, lines)
  } finally {
    lines.close()
    child.stdin.destroy()
    child.stdout.destroy()
    child.kill()
  }
}

export async function verifyNativeResumeAfterRemote(sessionId) {
  await withNativeCodex(process.env.DSH_HOST_CODEX_BINARY || 'codex', async request => {
    const threadId = sessionId.slice('codex:'.length)
    const deadline = Date.now() + 3500
    for (;;) {
      try {
        const {thread} = await request(2, 'thread/resume', {threadId, excludeTurns:true})
        if (thread?.id !== threadId) throw new Error('Native Codex resumed a different thread')
        return
      } catch (error) {
        if (!/active writer/i.test(error.message) || Date.now() >= deadline) throw error
        await new Promise(resolve => setTimeout(resolve, 120))
      }
    }
  })
}

async function verifyNativeThread(binary, cwd, newProject, observe) {
  return withNativeCodex(binary, async (request, lines) => {
    if (newProject) {
      await request(2,'project/create',{idempotencyKey:randomUUID(),name:'External catalog project',roots:[{path:cwd}]})
    }
    const {thread} = await request(3,'thread/start',{cwd,model:'web-chat-test'})
    let nextId = 6
    const runTurn = async text => {
      const completed = new Promise((resolve,reject) => {
        const receive = line => {
          const event = JSON.parse(line)
          if (event.method !== 'turn/completed' || event.params?.threadId !== thread.id) return
          clearTimeout(timer)
          lines.off('line', receive)
          resolve()
        }
        const timer = setTimeout(() => {
          lines.off('line', receive)
          reject(new Error('external turn did not finish'))
        }, 30000)
        lines.on('line', receive)
      })
      await Promise.all([completed, request(nextId++, 'turn/start', {threadId:thread.id, input:[{type:'text',text}]})])
    }
    await runTurn('Respond with REMOTE_CHAT_OK')
    const rename = name => request(5, 'thread/name/set', {threadId:thread.id, name})
    await observe(thread.id, rename, runTurn)
  })
}

export async function verifyExternalCatalog(cdp, selectedId) {
  const binary = process.env.DSH_HOST_CODEX_BINARY
  const root = dirname(process.env.CODEX_HOME)
  const draft = 'catalog sync keeps this draft'
  await cdp.evaluate("document.querySelector('[data-testid=composer-input]').focus()")
  await cdp.send('Input.insertText', {text:draft})
  const newProject = await mkdtemp(join(root,'new-project-'))
  for (const [cwd, title] of [[root,'Web chat test'],[newProject,'External catalog project']]) {
    await verifyNativeThread(binary, cwd, cwd === newProject, async (threadId, rename, runTurn) => {
      const selector = '[data-testid=session-item][data-session-id="codex:'+threadId+'"]'
      const row = 'document.querySelector(' + JSON.stringify(selector) + ')'
      try {
        await cdp.waitFor(row + "?.closest('.session-group')?.querySelector('.session-group-title')?.textContent === " + JSON.stringify(title),
          25000, 'external conversation appeared under '+title)
      } catch (error) {
        const state = await cdp.evaluate(`(async () => {
          const catalog = await window.__dshClient.listBackendCatalog('codex')
          const wanted = catalog.sessions.find(item => item.sessionId === ${JSON.stringify('codex:' + threadId)})
          return {hidden:document.hidden, connected:window.__dshClient.getState(), catalogRows:catalog.sessions.length,
            group:catalog.workspaces.find(item => item.workspaceId === wanted?.workspaceId)?.title,
            rowPresent:!!${row}, groupShown:${row}?.closest('.session-group')?.querySelector('.session-group-title')?.textContent}
        })()`)
        throw new Error(error.message + ' ' + JSON.stringify(state))
      }
      if (cwd === root) {
        const name = 'Renamed while reading another conversation'
        await rename(name)
        await cdp.waitFor(row + "?.querySelector('.session-row-title')?.textContent === " + JSON.stringify(name),
          25000, 'idle sidebar reflected a native Codex rename')
        await cdp.waitFor(row + "?.dataset.running === 'false'", 12000, 'external conversation idle before next turn')
        let finished = false
        const turn = runTurn('External sync check: reply with REMOTE_CHAT_OK').then(() => { finished = true })
        await Promise.all([turn, cdp.waitFor(row + "?.dataset.running === 'true'", 18000,
          'unopened Codex row shows active native turn').then(() => {
          if (finished) throw new Error('Unopened Codex row first reported running after the turn finished')
        })])
        await cdp.waitFor(row + "?.dataset.running === 'false'", 20000, 'unopened Codex row clears completed native turn')
      }
    })
    const current = await cdp.evaluate("document.querySelector('[data-testid=session-item][aria-current=true]')?.dataset.sessionId")
    const value = await cdp.evaluate("document.querySelector('[data-testid=composer-input]')?.value")
    if (current !== selectedId || value !== draft) throw new Error('Catalog refresh disturbed current thread or draft')
  }
  await cdp.evaluate("document.querySelector('[data-testid=composer-input]').select()")
  await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',windowsVirtualKeyCode:8})
  await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',windowsVirtualKeyCode:8})
  console.log('PASS  idle sidebar picks up native Codex creation, renaming, running and completion; selection and draft preserved')
}
