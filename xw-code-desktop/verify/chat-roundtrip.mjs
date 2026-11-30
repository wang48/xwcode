import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {modelReceivedPhoto, photoBase64, photoReply} from './mobile-image.mjs'

const result = (command, args, opts) => new Promise((resolve,reject) => {
  const child=spawn(command,args,{windowsHide:true,...opts})
  child.on('error',reject)
  child.on('exit',code=>code===0?resolve():reject(new Error('child exit '+code)))
})
const fixtureRoot = path.join(import.meta.dirname, '.tmp')
await fs.mkdir(fixtureRoot, {recursive:true})
const dir = await fs.mkdtemp(path.join(fixtureRoot, 'web-chat-'))
const home=path.join(dir,'codex')
await fs.mkdir(home)
const handoffOnly = process.argv.includes('--handoff-only')
const sharedControl = process.argv.includes('--shared-control')
const externalQueue = process.argv.includes('--external-queue-only')
  ? (await import('./external-queue.mjs')).createExternalQueueFixture() : undefined
let originalDraftRequests = 0
const server=http.createServer(async (req,res)=>{
  let body = ''
  for await (const chunk of req) body += chunk
  if (body.includes('External sync check')) await new Promise(resolve => setTimeout(resolve, 16000))
  if (!req.url?.endsWith('/responses')) {res.writeHead(404);res.end();return}
  const messages = JSON.parse(body).input
  await externalQueue?.observeModel(messages)
  const lastUser = messages?.findLast?.(message => message.role === 'user')
  const prompt = JSON.stringify(lastUser?.content ?? '')
  if (handoffOnly && prompt.includes('Continue typing in the original native window')) {
    await new Promise(resolve => setTimeout(resolve, 12000))
  }
  if (handoffOnly && prompt.includes('Send this image once to the original thread')) originalDraftRequests++
  const branch = prompt.includes('continue in branch')
  if (branch || prompt.includes('Shared conversation from desktop') || (sharedControl && prompt.includes('Shared conversation from phone'))) {
    await new Promise(resolve => setTimeout(resolve, 3500))
  }
  const streaming = sharedControl && /Shared conversation from desktop|Shared turn from terminal/.test(prompt)
  const replyText = streaming ? 'SHARED_PARTIAL REMOTE_CHAT_OK' : modelReceivedPhoto(JSON.parse(body).input) ? photoReply : 'REMOTE_CHAT_OK'
  // The configured model is loopback-only for both verification turns.
  const item={id:'msg_'+randomUUID(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:replyText,annotations:[]}]}
  const response={id:'resp_'+randomUUID(),object:'response',created_at:Math.floor(Date.now()/1000),model:'web-chat-test',output:[item],status:'completed',usage:{input_tokens:10,output_tokens:4,total_tokens:14}}
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  const reasoning = {id:'rs_'+randomUUID(),type:'reasoning',summary:[{type:'summary_text',text:'Checking the branch draft.'}]}
  const answerIndex = branch ? 1 : 0
  if (branch) response.output.unshift(reasoning)
  for(const event of [
    {type:'response.created',response:{...response,status:'in_progress',output:[]}},
    ...(branch ? [
      {type:'response.output_item.added',output_index:0,item:{...reasoning,summary:[]}},
      {type:'response.reasoning_summary_text.delta',item_id:reasoning.id,output_index:0,summary_index:0,delta:reasoning.summary[0].text},
      {type:'response.output_item.done',output_index:0,item:reasoning},
    ] : []),
    {type:'response.output_item.added',output_index:answerIndex,item:{...item,status:'in_progress',content:[]}},
    ...(streaming ? [{type:'response.output_text.delta',output_index:answerIndex,item_id:item.id,content_index:0,delta:'SHARED_PARTIAL '}] : []),
    {type:'response.output_text.delta',output_index:answerIndex,item_id:item.id,content_index:0,delta:streaming ? 'REMOTE_CHAT_OK' : replyText},
    {type:'response.output_item.done',output_index:answerIndex,item},
    {type:'response.completed',response}
  ]) {
    res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n')
    if (streaming && event.delta === 'SHARED_PARTIAL ') await new Promise(resolve => setTimeout(resolve, 12000))
    // Keep the branch live after text is visible, just like a native client
    // that has not yet sent the terminal turn notification.
    if (branch && event.type === 'response.output_item.done' && event.item.id === item.id) {
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  }
  res.end()
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const {createDshModel} = await import('./plugin-chat.mjs')
const dshModel = createDshModel()
await new Promise(resolve=>dshModel.listen(0,'127.0.0.1',resolve))
const clipboardFile = path.join((await import('node:os')).tmpdir(), 'codex-clipboard-'+randomUUID()+'.png')
const includeDsh = handoffOnly || sharedControl || process.argv.includes('--codex-only') ? '0' : '1'
const env={...process.env,CODEX_HOME:home,DSH_HOME:path.join(dir,'harness'),DEEPSEEK_BASE_URL:'http://127.0.0.1:'+dshModel.address().port,DEEPSEEK_API_KEY:'isolated-test',DSH_VERIFY_INPUT_HANDOFF:handoffOnly ? '1' : '0',DSH_VERIFY_COMBINED_CHAT:includeDsh,DSH_VERIFY_CODEX_CHAT:'1', DSH_VERIFY_PLUGIN_CHAT:includeDsh}
try{
 if (sharedControl) {
   if (!env.DSH_VERIFY_PEER_BROWSER) throw new Error('Set DSH_VERIFY_PEER_BROWSER to a Chromium browser executable')
   env.DSH_VERIFY_SHARED_CONTROL = '1'
 }
 await fs.writeFile(path.join(dir, 'gallery-photo.png'), Buffer.from(photoBase64, 'base64'))
 await fs.writeFile(clipboardFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw1sAAAAASUVORK5CYII=', 'base64'))
 await fs.writeFile(path.join(home,'config.toml'),`model = "web-chat-test"
model_provider = "localtest"
[model_providers.localtest]
name = "Web chat test"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
requires_openai_auth = false
`)
 const binary = env.DSH_HOST_CODEX_BINARY || (process.platform === 'win32' ? 'codex.exe' : 'codex')
 const proc=spawn(binary,['app-server'],{env,stdio:['pipe','pipe','ignore'],windowsHide:true})
 const lines=(await import('node:readline')).createInterface({input:proc.stdout})
 const req=(id,method,params)=>new Promise(resolve=>{const cb=line=>{const r=JSON.parse(line);if(r.id===id){lines.off('line',cb);resolve(r)}};lines.on('line',cb);proc.stdin.write(JSON.stringify({id,method,params})+'\n')})
 try {
   await req(1,'initialize',{clientInfo:{name:'check',version:'1'},capabilities:{experimentalApi:true}})
   proc.stdin.write('{"method":"initialized"}\n')
   const r=await req(2,'project/create',{idempotencyKey:randomUUID(),name:'Web chat test',roots:[{path:dir}]})
   if(r.error)throw new Error(r.error.message)
   const created = await req(3,'thread/start',{cwd:dir,model:'web-chat-test'})
   if(created.error) throw new Error(created.error.message)
   const threadId = created.result.thread.id
   env.DSH_VERIFY_EXTERNAL_THREAD = threadId
   const completed = new Promise((resolve,reject) => {
     const timeout = setTimeout(() => reject(new Error('external fixture turn timed out')), 30000)
     lines.on('line', line => {
       const event = JSON.parse(line)
       if(event.method === 'turn/completed') { clearTimeout(timeout); resolve() }
     })
   })
   const turn = await req(4,'turn/start',{threadId,input:[{type:'text',text:'Reply with REMOTE_CHAT_OK'},{type:'localImage',path:clipboardFile}]})
   if(turn.error) throw new Error(turn.error.message)
   await completed
   if (externalQueue) {
     let nextId = 5
     await externalQueue.verify({binary, env, threadId, lines, owner:async (method, params) => {
       const response = await req(nextId++, method, params)
       if (response.error) throw new Error(response.error.message)
       return response.result
     }})
   }
 } finally {lines.close();proc.stdin.destroy();proc.stdout.destroy();proc.kill()}
 console.log('isolated Codex thread saved')
 if (!externalQueue) await result(process.execPath,[path.join(import.meta.dirname,'run-verify.mjs')],{env,stdio:'inherit',cwd:path.dirname(import.meta.dirname)})
 if (handoffOnly && originalDraftRequests !== 1) throw new Error('Expected exactly one model request for the original image draft, got ' + originalDraftRequests)
} finally {await fs.unlink(clipboardFile).catch(()=>{});dshModel.closeAllConnections();dshModel.close();server.closeAllConnections();server.close()}
