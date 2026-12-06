// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
const state=vi.hoisted(()=>({user:'alice' as string|null,body:{} as Record<string,unknown>,rpc:vi.fn()}))
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({requestUserId:async()=>state.user,requestClient:async()=>({rpc:state.rpc})}))
import { mobileDataClient, mobileDataRpc, readMobileDataEmbed } from '~~/server/utils/mobileWidgetData'
const id='10000000-0000-4000-8000-000000000001'
const event=()=>({context:{params:{id}}}) as never
let route:(event:never)=>Promise<unknown>
beforeAll(async()=>{
  vi.stubGlobal('defineEventHandler',defineEventHandler);vi.stubGlobal('createError',createError)
  vi.stubGlobal('readBody',async()=>state.body);vi.stubGlobal('setHeader',vi.fn())
  route=(await import('~~/server/api/mobile/widget-data/[id]/rpc.post')).default as never
})
beforeEach(()=>{state.user='alice';state.body={method:'info'};state.rpc.mockReset().mockResolvedValue({data:{title:'Tasks',source:{code:'export function render(){}'}},error:null})})
describe('mobile shared-data HTTP boundary',()=>{
  it('requires the viewer and reads source only through the caller-scoped RPC',async()=>{
    expect(await readMobileDataEmbed(event(),id)).toMatchObject({id:'shared-data:'+id,dataSession:{id,viewerId:'alice'},code:'export function render(){}'})
    expect(state.rpc).toHaveBeenCalledWith('widget_data_info',{p_session:id})
    state.user=null;state.rpc.mockClear()
    await expect(mobileDataClient(event())).rejects.toMatchObject({statusCode:401})
    expect(state.rpc).not.toHaveBeenCalled()
  })
  it('does not accept arbitrary RPC names, session overrides or code-changing operations',async()=>{
    for(const method of ['widget_data_end','end','constructor','revoke','eval']){
      state.body={method};await expect(route(event())).rejects.toMatchObject({statusCode:400})
    }
    expect(state.rpc).not.toHaveBeenCalled()
    state.body={method:'write',p_session:'victim',updates:[{kind:'store',key:'todo',value:'x',expectedRev:0}]}
    await route(event())
    expect(state.rpc).toHaveBeenCalledWith('widget_data_write',{p_session:id,p_updates:state.body.updates})
  })
  it('reports conflicts and revoked access without returning private details',async()=>{
    state.rpc.mockResolvedValueOnce({data:null,error:{message:'data_conflict: private value',code:'40001'}})
    await expect(mobileDataRpc({rpc:state.rpc},'widget_data_write',{p_session:id})).rejects.toMatchObject({statusCode:409,statusMessage:'data_conflict',data:{code:'40001'}})
    state.rpc.mockResolvedValueOnce({data:null,error:{message:'access_revoked',code:'42501'}})
    await expect(readMobileDataEmbed(event(),id)).rejects.toMatchObject({statusCode:403,statusMessage:'access_revoked'})
  })
  it('rejects oversized or malformed write batches before reaching SQL',async()=>{
    // The native boundary now enforces the existing SQL limit of 100 atomic keys.
    for(const updates of [null,{},[],Array.from({length:101},()=>({})),[{value:'x'.repeat(500001)}]]){
      state.body={method:'write',updates};await expect(route(event())).rejects.toMatchObject({statusCode:400})
    }
    expect(state.rpc).not.toHaveBeenCalled()
  })
  it('keeps SQL permission and serialization codes authoritative even with generic messages', async()=>{
    state.rpc.mockResolvedValueOnce({data:null,error:{message:'owner_required',code:'42501'}})
    await expect(mobileDataRpc({rpc:state.rpc},'widget_data_end_native',{p_session:id})).rejects.toMatchObject({statusCode:403,statusMessage:'access_revoked'})
    state.rpc.mockResolvedValueOnce({data:null,error:{message:'source_conflict',code:'40001'}})
    await expect(mobileDataRpc({rpc:state.rpc},'widget_data_write',{p_session:id})).rejects.toMatchObject({statusCode:409,statusMessage:'data_conflict'})
  })
})
