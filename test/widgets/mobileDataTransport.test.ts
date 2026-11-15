// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mobileDataTransport, mobileTokenOwner } from '~/widgets/dataCollab/mobile'
const id = '10000000-0000-4000-8000-000000000001'
const jwt = (sub: string) => 'header.' + btoa(JSON.stringify({ sub })) + '.signature'
const fetcher = vi.fn()
beforeEach(() => { fetcher.mockReset().mockResolvedValue({ result: [] }); vi.stubGlobal('$fetch', fetcher) })
afterEach(() => vi.unstubAllGlobals())
describe('mobile shared-data transport', () => {
  it('pins the session and sends only bounded shared-data operations with a Bearer token', async () => {
    const transport = mobileDataTransport({ id, viewerId: 'alice' }, () => jwt('alice'))
    await transport.rpc('widget_data_write', { p_session: id, p_updates: [{ kind:'store',key:'todo',expectedRev:0,value:{done:true} }] })
    expect(fetcher).toHaveBeenCalledWith('/api/mobile/widget-data/' + id + '/rpc', expect.objectContaining({
      headers: { authorization: 'Bearer ' + jwt('alice') }, body: { method:'write',updates:[{kind:'store',key:'todo',expectedRev:0,value:{done:true}}] }
    }))
    expect((await transport.rpc('widget_data_end', {p_session:id})).error).not.toBeNull()
    expect((await transport.rpc('widget_data_info', {p_session:'other'})).error).not.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('drops a late previous-account result and accepts same-account token rotation', async () => {
    let token = jwt('alice'), resolve!: (value: unknown) => void
    fetcher.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const transport = mobileDataTransport({id,viewerId:'alice'},() => token)
    const pending = transport.rpc('widget_data_info',{p_session:id})
    token=jwt('bob'); resolve({result:{title:'private'}})
    expect((await pending).error?.message).toBe('access_revoked')
    expect((await transport.rpc('widget_data_info',{p_session:id})).error?.message).toBe('access_revoked')
    expect(fetcher).toHaveBeenCalledTimes(1)
    token=jwt('alice'); fetcher.mockResolvedValueOnce({result:true})
    expect((await transport.rpc('widget_data_accessible',{p_session:id})).data).toBe(true)
  })
  it('preserves conflict codes and revocation instead of silently switching to private widget storage', async () => {
    const transport=mobileDataTransport({id,viewerId:'alice'},()=>jwt('alice'))
    fetcher.mockRejectedValueOnce({statusCode:409,data:{statusMessage:'data_conflict',data:{code:'40001'}}})
    expect((await transport.rpc('widget_data_write',{p_session:id,p_updates:[]})).error).toEqual({message:'data_conflict',code:'40001'})
    fetcher.mockRejectedValueOnce({statusCode:403})
    expect((await transport.rpc('widget_data_info',{p_session:id})).error?.message).toBe('access_revoked')
    expect(mobileTokenOwner('invalid')).toBeNull()
  })
})
