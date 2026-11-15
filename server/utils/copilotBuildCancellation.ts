import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'

type Db=SupabaseClient<Database>

/** The parent link lives in durable job payloads, including queued continuations. */
export async function copilotBuildParentCancelled(db:Db,userId:string,runId?:string):Promise<boolean> {
  if (!runId) return false
  const {data,error}=await db.from('copilot_runs').select('status,cancelled_at').eq('id',runId).eq('user_id',userId).maybeSingle()
  if (error) throw new Error('Could not verify the parent operation')
  return !data || data.status==='cancelled' || !!data.cancelled_at
}

/** Explicit Stop is terminal; losing a streaming connection remains resumable. */
export async function cancelCopilotBuildJobs(db:Db,userId:string,runId:string):Promise<void> {
  const {error}=await db.from('widget_build_jobs')
    .update({status:'cancelled',cancelled_at:new Date().toISOString(),lease_until:null})
    .eq('user_id',userId).eq('payload->>copilotRunId',runId).in('status',['queued','running'])
  if (error) throw new Error('Could not cancel the widget builds')
}
