// @vitest-environment node
import {beforeEach,describe,expect,it,vi} from 'vitest'
import type {H3Event} from 'h3'
const h=vi.hoisted(()=>({deployments:[] as any[],head:'v1',allowed:true,invocations:[] as any[],writes:[] as any[],stamp:1000,delay:null as null|Promise<void>,attempts:{} as Record<string,number>,metadata:{} as Record<string,unknown>}))
vi.mock('~~/server/utils/glanceFeed',()=>({readGlanceFeed:async()=>({v:1,at:2000,widgets:{a:{versionId:'v1'},b:{versionId:'v1'},c:{versionId:'v1'},d:{versionId:'v1'}},glances:{a:{updatedAt:1000}}})}))
vi.mock('~~/server/utils/widgetApps/deployments',async(original)=>({
 ...(await original<typeof import('~~/server/utils/widgetApps/deployments')>()),
 appTable:()=>({select:()=>({eq:()=>({eq:()=>({in:async()=>({data:h.deployments,error:null})})})})}),
 invokeDeployment:async(input:any)=>{h.invocations.push(input);if(h.delay)await h.delay;return {envelope:{ok:true,result:{glance:{v:1,template:'metric',title:'Score',value:'1–0'},sourceUpdatedAt:h.stamp}}}}
}))
vi.mock('~~/server/utils/sharedRateLimit',()=>({RATE_BUCKET:{widgetAppCall:'app'},hitSharedRateLimit:async()=>({allowed:h.allowed})}))
vi.mock('~~/server/utils/widgetApps/appRoutes',()=>({appCloudflareEnv:()=>null}))
const {refreshNativeGlances}=await import('~~/server/utils/nativeGlanceRefresh')
const db={rpc:async(name:string,args:any)=>{
 if(h.head!==args.p_version)return{data:name==='native_glance_attempt' ? false : 'unsupported',error:null}
 const metadata=h.metadata[args.p_widget] as any
 if(name==='native_glance_attempt') {
  h.attempts[args.p_widget]=Math.max(h.attempts[args.p_widget] ?? 0,args.p_attempted_at)
  h.metadata[args.p_widget]={...metadata,versionId:args.p_version,attemptedAt:h.attempts[args.p_widget]}
  return{data:true,error:null}
 }
 if(metadata?.sourceUpdatedAt>args.p_source_updated_at || metadata?.attemptedAt>args.p_attempted_at)return{data:'stale',error:null}
 h.writes.push(args)
 h.metadata[args.p_widget]={...metadata,sourceUpdatedAt:args.p_source_updated_at}
 return{data:'updated',error:null}
},from:()=>{
 const chain:any={select:()=>chain,eq:()=>chain,in:async()=>({data:Object.entries(h.attempts).map(([doc_id,attemptedAt])=>({doc_id,data:h.metadata[doc_id] ?? {attemptedAt}}))}),maybeSingle:async()=>({data:h.head ? {data:{activeVersionId:h.head}} : null,error:null}),upsert:async(row:any)=>{h.attempts[row.doc_id]=row.data.attemptedAt;h.metadata[row.doc_id]=row.data;return{error:null}}}
 return chain
}} as any
const deployment=(id='a',owner='owner')=>({id:`dep-${id}`,deployer_id:owner,widget_id:id,version_id:'v1',status:'active',enabled:true,manifest:{nativeGlance:{route:'summary'},api:{summary:{method:'GET'}}}})
beforeEach(()=>{h.deployments=[deployment()];h.head='v1';h.allowed=true;h.invocations=[];h.writes=[];h.stamp=1000;h.delay=null;h.attempts={};h.metadata={}})
describe('native source refresh selection and persistence',()=>{
 it('refreshes only selected owned opted-in active widget versions with restricted invocation',async()=>{
  h.deployments=[deployment(),deployment('b'),deployment('a','other')]
  const result=await refreshNativeGlances(db,'owner',['a'],{} as H3Event)
  expect(h.invocations).toHaveLength(1)
  expect(h.invocations[0]).toMatchObject({trigger:'glance',kind:'api',name:'summary',deadlineMs:3000,budget:{ai:0,calls:8},caller:{id:'owner',role:'owner'}})
  expect(h.writes[0]).toMatchObject({p_user:'owner',p_widget:'a',p_version:'v1',p_glance:{updatedAt:1000},p_source_updated_at:1000})
  expect(result.refresh.a?.status).toBe('updated')
 })
 it('retains cached source data without invoking when throttled',async()=>{
  h.allowed=false
  const result=await refreshNativeGlances(db,'owner',['a'],{} as H3Event)
  expect(h.invocations).toEqual([])
  expect(h.writes).toEqual([])
  expect(result.glances.a?.updatedAt).toBe(1000)
  expect(result.refresh.a?.status).toBe('throttled')
 })
 it('does not write into a deleted or changed widget after source fetch',async()=>{
  h.head='v2'
  const result=await refreshNativeGlances(db,'owner',['a'],{} as H3Event)
  expect(h.writes).toEqual([])
  expect(result.refresh.a?.status).toBe('unsupported')
 })
 it('atomically rejects a version replaced while the source request was in flight',async()=>{
  let release!:()=>void
  h.delay=new Promise<void>(resolve=>{release=resolve})
  const pending=refreshNativeGlances(db,'owner',['a'],{} as H3Event)
  for(let i=0;i<12 && h.invocations.length===0;i++)await Promise.resolve()
  expect(h.invocations).toHaveLength(1)
  h.head='v2'
  release()
  const result=await pending
  expect(h.writes).toEqual([])
  expect(result.refresh.a?.status).toBe('unsupported')
 })
 it('rejects a source timestamp older than a previous native result from the same version',async()=>{
  h.metadata.a={attemptedAt:100,versionId:'v1',sourceUpdatedAt:1500}
  h.attempts.a=100
  h.stamp=1000
  const result=await refreshNativeGlances(db,'owner',['a'],{} as H3Event,2000)
  expect(h.writes).toEqual([])
  expect(result.refresh.a?.status).toBe('error')
 })
 it('rotates more than three eligible sources using durable attempts and reports deferred sources as throttled',async()=>{
  h.deployments=['a','b','c','d'].map(id=>deployment(id))
  const first=await refreshNativeGlances(db,'owner',['a','b','c','d'],{} as H3Event,2000)
  expect(h.invocations).toHaveLength(3)
  expect(first.refresh.d?.status).toBe('throttled')
  h.invocations=[]
  await refreshNativeGlances(db,'owner',['a','b','c','d'],{} as H3Event,3000)
  expect(h.invocations[0].deployment.widget_id).toBe('d')
 })
 it('coalesces concurrent requests for the same version',async()=>{
  let release!:()=>void
  h.delay=new Promise<void>(resolve=>{release=resolve})
  const first=refreshNativeGlances(db,'owner',['a'],{} as H3Event)
  const second=refreshNativeGlances(db,'owner',['a'],{} as H3Event)
  for(let i=0;i<8;i++)await Promise.resolve()
  release()
  await Promise.all([first,second])
  expect(h.invocations).toHaveLength(1)
  expect(h.writes).toHaveLength(1)
 })
})
