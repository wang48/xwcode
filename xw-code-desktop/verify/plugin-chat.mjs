import {verifyComposer} from './chat-composer.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {modelReceivedPhoto, photoReply} from './mobile-image.mjs'

// Exercise the shipped plugin and DSH runtime using an isolated home and a loopback model.
export async function verifyPluginChat({ home, serverUrl, credentials, port, cdp }) {
  const name = 'DSH Web integration test'
  const model = createDshModel()
  await fs.mkdir(home, {recursive:true})
  const pkg = path.resolve('../xw-code-host/.tmp-pack/package')
  await fs.cp(pkg,path.join(home,'profiles/web/node_modules/ds-harness-remote'),{recursive:true})
  const patch = path.join(home,'verify.yml')
  await fs.writeFile(patch,JSON.stringify([{insert:[{id:'ds-harness-remote',name:'ds-harness-remote',config:{enabled:true,role:'host',deviceName:name,serverUrl,forceRelay:true,terminal:{enabled:false},codex:{enabled:false}}}]}]))
  await new Promise(resolve=>model.listen(0,'127.0.0.1',resolve))
  const desktop = process.env.DSH_VERIFY_HARNESS_DIR || path.join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness')
  const entry = path.join(desktop,'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
  const origin = 'http://127.0.0.1:'+port
  const child = spawn(path.join(desktop,'DeepSeek Harness.exe'),['--expose-internals',entry,'web','--patch',patch,'--no-open','--host','127.0.0.1','--port',String(port)],{
    cwd:home, windowsHide:true,stdio:['ignore','pipe','ignore'],env:{...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',DEEPSEEK_API_KEY:'isolated-test',DEEPSEEK_BASE_URL:'http://127.0.0.1:'+model.address().port}
  })
  try {
    const url = await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('DSH test runtime startup timed out')),45000)
      createInterface({input:child.stdout}).on('line',line=>{
        const u=URL.parse(line.replace(/^dsh web: /,''))
        if(u?.origin===origin && u.searchParams.has('token')){clearTimeout(timer);resolve(u)}
      })
      const fail=()=>{clearTimeout(timer);reject(new Error('DSH test runtime exited'))}
      child.once('error',fail);child.once('exit',fail)
    })
    const auth=await fetch(url,{redirect:'manual'})
    const cookie=auth.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')
    const method='host.account.login'
    let loginError = ''
    for(let i=0;i<30;i++){
      const login=await fetch(origin+'/ds-harness-remote/'+method,{method:'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload:{email:credentials.account,password:credentials.password}})})
      const body = await login.text()
      if (login.status === 404 || login.status === 503 || !body.trim()) {
        loginError = '插件授权接口尚未就绪（HTTP ' + login.status + '）'
        await new Promise(resolve => setTimeout(resolve, 500))
        continue
      }
      const data=JSON.parse(body)
      if(data.result?.ok){loginError='';break}
      loginError=String(data.result?.error?.message||data.result?.error?.code||login.status).replaceAll(credentials.password,'[redacted]')
      if(data.result?.error?.code!=='internal')break
      await new Promise(resolve=>setTimeout(resolve,500))
    }
    if(loginError)throw new Error('DSH plugin login: '+loginError)
    await cdp.waitFor(`window.__dshClient.listHosts().then(hosts=>hosts.some(h=>h.online && h.name===${JSON.stringify(name)}))`,30000,'original DSH plugin online')
    const hostId = await cdp.evaluate(`window.__dshClient.listHosts().then(hosts=>hosts.find(h=>h.online && h.name===${JSON.stringify(name)}).deviceId)`)
    await verifyDshConversation({cdp,hostId,home})
  } finally { child.kill();model.closeAllConnections();model.close() }
}




export function createDshModel(onMessages, reply = () => 'REMOTE_DSH_OK') {
  return createServer(async (req, res) => {
    if (req.url?.includes('/models')) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({data:[{id:'deepseek-v4-flash',type:'model',display_name:'deepseek-v4-flash'}]}))
      return
    }
    if (!req.url?.includes('/messages')) { res.writeHead(404); res.end(); return }
    let body = ''
    for await (const chunk of req) body += chunk
    if (body.includes('XW_TEST_REJECT_MODEL_REQUEST')) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'test-private-diagnostic' } }))
      return
    }
    const messages = JSON.parse(body).messages
    onMessages?.(messages)
    const marker = modelReceivedPhoto(messages) ? photoReply : reply(messages)
    const message = { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: 'deepseek-v4-flash', content: [], stop_reason: null, usage: {input_tokens: 5, output_tokens: 0} }
    res.writeHead(200, {'Content-Type':'text/event-stream'})
    for (const event of [
      {type:'message_start',message},
      {type:'content_block_start',index:0,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text:marker}},
      {type:'content_block_stop',index:0},
      {type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}},
      {type:'message_stop'},
    ]) res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n')
    res.end()
  })
}

export async function verifyDshConversation({cdp,hostId,home}) {
  const target = await cdp.evaluate(`(async()=>{
    const c=window.__dshClient, host=(await c.listHosts()).find(h=>h.deviceId===${JSON.stringify(hostId)})
    await c.connect(host)
    try {
      const s=await c.createSession({cwd:${JSON.stringify(home)}})
      await c.openSession(s.sessionId)
      let text='',done=false
      const off=c.onEvent(e=>{
        if(e.sessionId!==s.sessionId)return
        if(e.type==='assistant/delta')text+=e.text
        if(e.message?.role==='assistant' && e.message.text)text=e.message.text
        if(e.type==='assistant/done'||(e.type==='session/updated'&&e.running===false))done=true
      })
      try {
        await c.prompt(s.sessionId,'Reply with REMOTE_DSH_OK only.')
        const deadline=Date.now()+45000
        while(!(done&&text.includes('REMOTE_DSH_OK'))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,200))
        if(!text.includes('REMOTE_DSH_OK'))throw new Error('No visible DSH reply')
        await c.closeSession()
        await c.openSession(s.sessionId)
        if(!(await c.history(s.sessionId)).some(m=>m.role==='assistant'&&m.text.includes('REMOTE_DSH_OK')))throw new Error('No saved DSH reply')
        return {hostId:host.deviceId,sessionId:s.sessionId}
      } finally {off()}
    }finally{await c.disconnect()}
    return true
  })()`)
  await verifyComposer(cdp,target,'REMOTE_DSH_OK')
}
