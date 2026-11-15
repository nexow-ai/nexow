// @vitest-environment node
import {describe,expect,it,vi} from 'vitest'
import {nativeGlanceResult} from '~~/server/utils/nativeGlanceRefresh'
import {checkManifestGrant} from '~~/server/utils/widgetApps/waAuth'
import {validateManifest,type AppManifest} from '~/widgets/apps/manifest'
import type {InvocationPayload} from '~~/server/utils/widgetApps/invocationToken'
import {buildBackendCtx} from '~~/server/widgetApps/prelude/ctx.mjs'

const manifest:AppManifest={version:1,slug:'scores',name:'Scores',api:{summary:{method:'GET',auth:'owner'}},nativeGlance:{route:'summary'},collections:{games:{read:'backend'}},permissions:{egress:['sports.example.org'],ai:{},connections:['scores']}}
const payload:InvocationPayload={v:1,d:'deployment',t:'glance',n:'summary',c:'owner',r:'owner',exp:Date.now()+3000,j:'one',b:{ai:0,calls:8,depth:0}}

describe('read-only native glance authority',()=>{
 it('only opts a declared GET route into native source refresh',()=>{
   expect(validateManifest(manifest).ok).toBe(true)
   expect(validateManifest({...manifest,api:{summary:{method:'POST',auth:'owner'}}}).ok).toBe(false)
   expect(validateManifest({...manifest,nativeGlance:{route:'missing'}}).ok).toBe(false)
 })
 it('denies AI, all platform mutations and money even though caller role is owner',()=>{
   for (const [op,body] of [
     ['db',{collection:'games',op:'insert'}],['db',{collection:'games',op:'delete'}],['state',{op:'set'}],
     ['notify',{}],['emit',{}],['glance',{}],['ai/chat',{}],['ai/agent',{}],['wallet/intent',{}],['wallet/verify',{}],['realtime',{}],['members',{op:'setRole'}],['connection',{method:'sinkInsert',connectionId:'scores'}]
   ] as const) expect(()=>checkManifestGrant(op,manifest,payload,body)).toThrow('read-only')
   expect(()=>checkManifestGrant('state',manifest,payload,{op:'get'})).not.toThrow()
   expect(()=>checkManifestGrant('db',manifest,payload,{op:'find',collection:'games'})).not.toThrow()
   expect(()=>checkManifestGrant('connection',manifest,payload,{method:'history',connectionId:'scores'})).not.toThrow()
   expect(()=>checkManifestGrant('http-read',manifest,payload,{})).not.toThrow()
   expect(()=>checkManifestGrant('http-read',manifest,{...payload,t:'api'},{})).toThrow('only available')
 })
 it('keeps the actual source stamp and rejects fabricated, missing or regressed timestamps',()=>{
   const glance={v:1,template:'metric',title:'Score',value:'1–0'}
   expect(nativeGlanceResult({glance,sourceUpdatedAt:1000},2000).updatedAt).toBe(1000)
   for (const stamp of [undefined,3000,0,NaN,999]) expect(()=>nativeGlanceResult({glance,sourceUpdatedAt:stamp},2000,1000)).toThrow('timestamp')
 })
 it('uses a signed host GET proxy for ctx.http and refuses POST before network I/O',async()=>{
   const calls=vi.fn(async(_path:string,_init?:RequestInit)=>new Response(JSON.stringify({ok:true,result:{status:200,text:'{"score":"1–0"}'}}),{headers:{'content-type':'application/json'}}))
   const token=btoa(JSON.stringify(payload))+'.signature'
   const ctx=buildBackendCtx({manifest,deploymentId:'deployment',env:{},token,call:{},deadlineAt:Date.now()+3000,nexowFetch:calls,budget:{calls:8}})
   const response=await ctx.http('https://sports.example.org/scores')
   expect(await response.json()).toEqual({score:'1–0'})
   expect(calls.mock.calls[0]![0]).toBe('/_wa/http-read')
   await expect(ctx.http('https://sports.example.org/scores',{method:'POST'})).rejects.toThrow('GET-only')
   expect(calls).toHaveBeenCalledOnce()
 })
})
