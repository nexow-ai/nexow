// @vitest-environment node
import {describe,it,expect,vi} from 'vitest'
import {nativeGlanceHttp} from '~~/server/utils/nativeGlanceHttp'
import type {AppManifest} from '~/widgets/apps/manifest'
const manifest:AppManifest={version:1,slug:'scores',name:'Scores',permissions:{egress:['scores.public.org']}}
describe('native source HTTP boundary',()=>{
 it('allows one declared GET, preserves source age headers and drops unsafe headers',async()=>{
  const request=vi.fn(async(_url:URL | RequestInfo,_init?:RequestInit)=>new Response('{"score":1}',{headers:{'date':'Sun, 15 Nov 2026 12:00:00 GMT','set-cookie':'secret'}}))
  const result=await nativeGlanceHttp(manifest,{url:'https://scores.public.org/live',headers:{'x-api-key':'provider-secret',cookie:'account-session',host:'localhost'}},request)
  expect(result.headers.date).toBe('Sun, 15 Nov 2026 12:00:00 GMT')
  expect(result.headers['set-cookie']).toBeUndefined()
  expect(request.mock.calls[0]![1]).toMatchObject({method:'GET',redirect:'error',headers:{'x-api-key':'provider-secret','cache-control':'no-cache'}})
  expect(request.mock.calls[0]![1]?.headers).not.toHaveProperty('cookie')
 })
 it('refuses writes, undeclared/internal endpoints and oversized streamed responses',async()=>{
  const network=vi.fn(async()=>new Response('x'.repeat(32001)))
  await expect(nativeGlanceHttp(manifest,{url:'https://scores.public.org',method:'POST'},network)).rejects.toThrow('GET-only')
  await expect(nativeGlanceHttp(manifest,{url:'https://other.public.org'},network)).rejects.toThrow('not declared')
  await expect(nativeGlanceHttp(manifest,{url:'https://127.0.0.1'},network)).rejects.toThrow()
  expect(network).not.toHaveBeenCalled()
  await expect(nativeGlanceHttp(manifest,{url:'https://scores.public.org/live'},network)).rejects.toThrow('too large')
 })
})
