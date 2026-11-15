// A native read token may request ONLY opted-in, selected, owned source reads.
import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { normalizeGlance } from '~/native/glanceContract'
import { readGlanceFeed, type GlanceFeed } from './glanceFeed'
import { appRpc, appTable, invokeDeployment, type DeploymentRow } from './widgetApps/deployments'
import { appCloudflareEnv } from './widgetApps/appRoutes'
import { hitSharedRateLimit, RATE_BUCKET } from './sharedRateLimit'
import type { RateLimitState } from './rateLimit'

type Db=SupabaseClient<Database>
export type NativeRefreshStatus='updated'|'unchanged'|'throttled'|'unsupported'|'error'
export type NativeRefreshMetadata=Record<string,{status:NativeRefreshStatus;at:number}>
const fallback=new Map<string,RateLimitState>()
const active=new Map<string,Promise<NativeRefreshStatus>>()
export function nativeGlanceResult(value:unknown,now:number,previousStamp=0) {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Native glance route must return {glance,sourceUpdatedAt}')
  const body=value as Record<string,unknown>
  const stamp=body.sourceUpdatedAt
  if (typeof stamp!=='number' || !Number.isFinite(stamp) || stamp<=0 || stamp>now || stamp<previousStamp) throw new Error('A valid source timestamp is required')
  const checked=normalizeGlance(body.glance,stamp)
  if (!checked.ok) throw new Error(checked.error)
  return checked.glance
}

export async function refreshNativeGlances(db:Db,userId:string,ids:readonly string[],event:H3Event,now=Date.now()):Promise<GlanceFeed & {refresh:NativeRefreshMetadata}> {
  const feed=await readGlanceFeed(db,userId,now,ids)
  const refresh:NativeRefreshMetadata={}
  for (const id of ids) refresh[id]={status:'unsupported',at:now}
  let deployments:DeploymentRow[]=[]
  try {
    const result=await appTable<DeploymentRow>(db,'widget_app_deployments').select('*').eq('deployer_id',userId).eq('status','active').in('widget_id',[...ids])
    if (result.error) throw result.error
    deployments=result.data ?? []
  } catch { return {...feed,refresh} }

  // Durable attempt order prevents the first three selected slots starving the
  // rest, including across isolates and when a source is repeatedly failing.
  const attempts=new Map<string,number>()
  const sourceStamps=new Map<string,{versionId:string;at:number}>()
  try {
    const previous=await db.from('user_docs').select('doc_id,data').eq('user_id',userId).eq('collection','native-glance-refresh').eq('deleted',false).in('doc_id',[...ids])
    for(const row of previous.data ?? []) {
      const at=(row.data as {attemptedAt?:unknown})?.attemptedAt
      if(typeof at==='number' && Number.isFinite(at)) attempts.set(row.doc_id,at)
      const data=row.data as {versionId?:unknown;sourceUpdatedAt?:unknown}
      if(typeof data?.versionId==='string' && typeof data.sourceUpdatedAt==='number' && Number.isFinite(data.sourceUpdatedAt)) sourceStamps.set(row.doc_id,{versionId:data.versionId,at:data.sourceUpdatedAt})
    }
  } catch { /* A source read can still succeed if attempt metadata is unavailable. */ }
  const candidates=deployments.filter(deployment=>{
    const id=deployment.widget_id
    return id && ids.includes(id) && deployment.deployer_id===userId && deployment.status==='active' && deployment.enabled!==false
      && deployment.version_id && deployment.version_id===feed.widgets[id]?.versionId
      && deployment.manifest.nativeGlance?.route
      && deployment.manifest.api?.[deployment.manifest.nativeGlance.route]?.method==='GET'
  }).sort((a,b)=>(attempts.get(a.widget_id!) ?? 0)-(attempts.get(b.widget_id!) ?? 0))
  for(const candidate of candidates) refresh[candidate.widget_id!]={status:'throttled',at:now}
  const eligible=candidates.slice(0,3)
  // At most three invocations per request; each has a hard 3-second engine limit.
  const refreshOne=async(deployment:DeploymentRow)=>{
    const id=deployment.widget_id!
    const key=`${userId}:${id}:${deployment.version_id}`
    const operation=async():Promise<NativeRefreshStatus>=>{
      const attempt=await appRpc(db,'native_glance_attempt',{p_user:userId,p_widget:id,p_version:deployment.version_id,p_attempted_at:now})
      if (attempt.error) throw new Error('Could not claim native source refresh')
      if (attempt.data !== true) return 'unsupported'
      const interval=Math.min(1800,Math.max(60,deployment.manifest.nativeGlance?.minIntervalSeconds ?? 300))
      const allowance=await hitSharedRateLimit(db,RATE_BUCKET.widgetAppCall,`native-glance:${deployment.id}`,1,interval*1000,fallback)
      if (!allowance.allowed) return 'throttled'
      const route=deployment.manifest.nativeGlance!.route
      const {envelope}=await invokeDeployment({supabase:db,env:appCloudflareEnv(event),deployment,kind:'api',name:route,trigger:'glance',caller:{id:userId,role:'owner'},call:{method:'GET',route,query:{},body:null,caller:{id:userId,username:null,role:'owner'}},deadlineMs:3000,budget:{ai:0,calls:8}})
      if (!envelope.ok || (envelope.status !== undefined && (envelope.status<200 || envelope.status>=300))) return 'error'
      const previous=sourceStamps.get(id)
      const glance=nativeGlanceResult(envelope.result,Date.now(),previous?.versionId===deployment.version_id ? previous.at : 0)
      // A server-only RPC locks and checks the widget head and source stamp in
      // the SAME transaction as both cache writes. A pre-write SELECT is racy.
      const committed=await appRpc(db,'native_glance_commit',{p_user:userId,p_widget:id,p_version:deployment.version_id,p_glance:glance,p_source_updated_at:glance.updatedAt,p_attempted_at:now})
      if (committed.error) throw new Error('Could not commit native source refresh')
      if (committed.data === 'updated' || committed.data === 'unchanged' || committed.data === 'unsupported') return committed.data
      return 'error'
    }
    try {
      let pending=active.get(key)
      if (!pending) { pending=operation();active.set(key,pending) }
      try { refresh[id]={status:await pending,at:Date.now()} } finally { if(active.get(key)===pending) active.delete(key) }
    } catch { refresh[id]={status:'error',at:Date.now()} }
  }
  await Promise.all(eligible.slice(0,2).map(refreshOne))
  if (eligible[2]) await refreshOne(eligible[2])
  const current=await readGlanceFeed(db,userId,Date.now(),ids)
  return {...current,refresh}
}
