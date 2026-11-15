// @vitest-environment node
import {describe,expect,it} from 'vitest'
import {cancelCopilotBuildJobs,copilotBuildParentCancelled} from '~~/server/utils/copilotBuildCancellation'

function fixture(){
 const jobs=[
  {id:'mine',user_id:'alice',status:'running',payload:{copilotRunId:'run1'}},
  {id:'queued',user_id:'alice',status:'queued',payload:{copilotRunId:'run1'}},
  {id:'done',user_id:'alice',status:'done',payload:{copilotRunId:'run1'}},
  {id:'different-run',user_id:'alice',status:'running',payload:{copilotRunId:'run2'}},
  {id:'other-account',user_id:'bob',status:'running',payload:{copilotRunId:'run1'}}
 ] as Array<Record<string,any>>
 const runs=[{id:'run1',user_id:'alice',status:'running',cancelled_at:null as string|null}]
 let failure=false
 const db={from(table:string){
  const rows=table==='copilot_runs' ? runs : jobs
  const filters:Array<(row:Record<string,any>)=>boolean>=[]
  let patch:Record<string,unknown>|null=null
  const value=(row:Record<string,any>,column:string)=>column==='payload->>copilotRunId' ? row.payload?.copilotRunId : row[column]
  const result=()=>{
   if(failure)return{data:null,error:{message:'unavailable'}}
   const selected=rows.filter(row=>filters.every(filter=>filter(row)))
   if(patch)for(const row of selected)Object.assign(row,patch)
   return{data:selected,error:null}
  }
  const query:any={select:()=>query,update:(data:Record<string,unknown>)=>(patch=data,query),eq:(column:string,input:unknown)=>(filters.push(row=>value(row,column)===input),query),in:(column:string,values:unknown[])=>(filters.push(row=>values.includes(value(row,column))),query),maybeSingle:async()=>{const out=result();return{...out,data:out.data?.[0] ?? null}},then:(resolve:any,reject:any)=>Promise.resolve(result()).then(resolve,reject)}
  return query
 }} as any
 return{db,jobs,runs,fail:()=>{failure=true}}
}
describe('durable Copilot build cancellation',()=>{
 it('cancels only active child jobs of the owner and selected parent',async()=>{
  const {db,jobs,runs}=fixture()
  await cancelCopilotBuildJobs(db,'alice','run1')
  expect(jobs.filter(job=>job.status==='cancelled').map(job=>job.id)).toEqual(['mine','queued'])
  expect(runs[0]!.status).toBe('running')
  expect(jobs[0]).toMatchObject({cancelled_at:expect.any(String),lease_until:null})
 })
 it('checks a parent under its owner and treats a lost parent as withdrawn',async()=>{
  const {db,runs}=fixture()
  expect(await copilotBuildParentCancelled(db,'alice','run1')).toBe(false)
  runs[0]!.cancelled_at=new Date().toISOString()
  expect(await copilotBuildParentCancelled(db,'alice','run1')).toBe(true)
  expect(await copilotBuildParentCancelled(db,'bob','run1')).toBe(true)
  expect(await copilotBuildParentCancelled(db,'alice')).toBe(false)
 })
 it('surfaces cancellation and parent-verification failures instead of acknowledging success',async()=>{
  const {db,fail}=fixture();fail()
  await expect(cancelCopilotBuildJobs(db,'alice','run1')).rejects.toThrow('Could not cancel')
  await expect(copilotBuildParentCancelled(db,'alice','run1')).rejects.toThrow('Could not verify')
 })
})
