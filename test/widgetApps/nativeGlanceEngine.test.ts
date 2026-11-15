// @vitest-environment node
import {afterAll,beforeAll,describe,expect,it} from 'vitest'
import {createServer,type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {nodeEngine} from '~~/server/utils/widgetApps/nodeEngine'
import type {EngineDeployment} from '~~/server/utils/widgetApps/engine'
import {mintInvocationToken,verifyInvocationToken,type InvocationPayload} from '~~/server/utils/widgetApps/invocationToken'
import {checkManifestGrant,type WaOp} from '~~/server/utils/widgetApps/waAuth'
import {nativeGlanceResult} from '~~/server/utils/nativeGlanceRefresh'
import {nativeGlanceHttp} from '~~/server/utils/nativeGlanceHttp'
import type {AppManifest} from '~/widgets/apps/manifest'

const manifest:AppManifest={version:1,slug:'native-score',name:'Native score',api:{summary:{method:'GET',auth:'owner'}},nativeGlance:{route:'summary'},collections:{games:{read:'backend'}},permissions:{egress:['scores.example.org'],ai:{}}}
const deployment={id:'native-engine-proof',scriptName:'native-engine-proof',manifest} as EngineDeployment
const signingKey='local-native-engine-test-key'
let server:Server,origin:string,root:string
let source={score:'1–0',updatedAt:Date.now()-10000}
const reads:Array<{url:string;method:string}>=[],ops:string[]=[]
beforeAll(async()=>{
 root=mkdtempSync(join(tmpdir(),'nexow-native-engine-'))
 server=createServer((req,res)=>{
  let raw=''
  req.on('data',chunk=>{raw+=chunk})
  req.on('end',()=>{void(async()=>{
   try{
    const verified=await verifyInvocationToken(String(req.headers['x-wa-token'] ?? ''),signingKey)
    if(!verified.ok)throw new Error('Invalid invocation signature')
    const op=String(req.url ?? '').replace('/_wa/','') as WaOp
    const body=JSON.parse(raw)
    ops.push(op)
    checkManifestGrant(op,manifest,verified.payload,body)
    if(op!=='http-read')throw new Error('Unexpected source capability')
    const result=await nativeGlanceHttp(manifest,body,async(url,options)=>{
     reads.push({url:String(url),method:options?.method ?? 'GET'})
     return new Response(JSON.stringify(source),{headers:{'content-type':'application/json'}})
    })
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({ok:true,result}))
   }catch(error){
    res.statusCode=403
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({ok:false,error:{code:'forbidden',message:error instanceof Error ? error.message : String(error)}}))
   }
  })()})
 })
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
 origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async()=>{
 await new Promise<void>(resolve=>server.close(()=>resolve()))
 rmSync(root,{recursive:true,force:true})
})

describe('native glance through the deployed node engine and current prelude',()=>{
 it('reads a fresh source via signed GET capability, preserves its time and denies old/raw/write/AI paths',async()=>{
  const engine=nodeEngine({rootDir:root,nexowOrigin:origin})
  const code=`export default {api:{summary:async(req,ctx)=>{
    if(req.query.mode==='raw')return await fetch('https://scores.example.org/live');
    if(req.query.mode==='write')return await ctx.db.insert('games',{score:'fake'});
    if(req.query.mode==='ai')return await ctx.ai.chat({messages:[]});
    if(req.query.mode==='post')return await ctx.http('https://scores.example.org/live',{method:'POST'});
    const response=await ctx.http('https://scores.example.org/live');
    const source=await response.json();
    return {glance:{v:1,template:'metric',title:'Score',value:source.score},sourceUpdatedAt:source.updatedAt};
  }}}`
  expect(await engine.deploy({deployment,modules:[{path:'backend/index.js',code}],secrets:{}})).toEqual({ok:true})
  const invoke=async(mode='source')=>{
   const payload:InvocationPayload={v:1,d:deployment.id,t:'glance',n:'summary',c:'owner',r:'owner',j:crypto.randomUUID(),exp:Date.now()+10000,b:{calls:8,ai:0,depth:0}}
   const token=await mintInvocationToken(payload,signingKey)
   return await (await engine.invoke({deployment,request:new Request('https://widget.internal/api/summary',{method:'POST',headers:{'x-wa-token':token,'x-wa-deadline':String(Date.now()+3000),'content-type':'application/json'},body:JSON.stringify({call:{method:'GET',route:'summary',query:{mode},caller:{id:'owner',role:'owner'}}})}),limits:{cpuMs:20,subRequests:8},egressHosts:[]})).json()
  }
  const first=await invoke()
  expect(first).toMatchObject({ok:true,result:{glance:{value:'1–0'},sourceUpdatedAt:source.updatedAt}})
  expect(nativeGlanceResult(first.result,Date.now()).updatedAt).toBe(source.updatedAt)
  source={score:'2–0',updatedAt:source.updatedAt+1000}
  const fresh=await invoke()
  expect(nativeGlanceResult(fresh.result,Date.now())).toMatchObject({value:'2–0',updatedAt:source.updatedAt})
  expect(reads).toEqual([{url:'https://scores.example.org/live',method:'GET'},{url:'https://scores.example.org/live',method:'GET'}])
  for(const mode of ['raw','write','ai','post']){
   const refused=await invoke(mode)
   expect(refused.ok,mode).toBe(false)
   expect(refused.error.message,mode).toMatch(/egress refused|read-only|GET-only/)
  }
  expect(reads).toHaveLength(2)
  expect(ops).toEqual(['http-read','http-read','db','ai/chat'])
  await engine.remove(deployment)
 })
})
