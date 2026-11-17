import { describe, expect, it } from 'vitest'
import { cachedWidgetModuleImports, safeNativeModuleUrl, widgetModuleCachePlan, type NativeModuleSource } from '../../app/widgets/mobileModuleCache'
import { loadNativeWidget } from '../../app/widgets/mobileOfflineShell'

const decode = (url: string) => Buffer.from(url.split(',')[1]!, 'base64').toString('utf8')
describe('canonical native offline module graph', () => {
  it('warms relative nested imports once and reopens from the same public cache after restart', async () => {
    const sources: Record<string, string> = {
      'https://esm.sh/chart.js@4': 'export {Chart} from "/chart.js@4/es2022/chart.mjs";',
      'https://esm.sh/chart.js@4/es2022/chart.mjs': 'import {color} from "./color.mjs"; export const Chart=color;',
      'https://esm.sh/chart.js@4/es2022/color.mjs': 'export const color=42;',
    }
    const cache = new Map<string, NativeModuleSource>()
    const files = [{ path: 'index.js', code: 'import {Chart} from "https://esm.sh/chart.js@4"; export const value=Chart;' }]
    const first = await cachedWidgetModuleImports(files, async url => {
      expect(sources[url]).toBeDefined()
      const module = { url, baseUrl: url, source: sources[url]! }
      cache.set(url, module); return module
    })
    expect(Object.keys(first)).toHaveLength(3)
    expect(decode(first['https://esm.sh/chart.js@4/es2022/chart.mjs']!)).toContain('https://esm.sh/chart.js@4/es2022/color.mjs')
    const reopened = await cachedWidgetModuleImports(files, async url => cache.get(url) ?? null)
    expect(reopened).toEqual(first)
  })
  it('terminates a cyclic dependency graph without nesting data URLs', async () => {
    const result = await cachedWidgetModuleImports([{ path: 'index.js', code: 'import "https://esm.sh/a.mjs"' }], async url => ({url,baseUrl:url,source:url.endsWith('a.mjs')?'import "./b.mjs";':'import "./a.mjs";'}))
    expect(Object.keys(result)).toHaveLength(2)
    expect(decode(result['https://esm.sh/a.mjs']!)).toBe('import "https://esm.sh/b.mjs";')
  })
  it('refuses private/auth/API origins and credential-bearing CDN URLs', async () => {
    for (const url of ['https://x.nexow.ai/api/private','http://esm.sh/react','https://esm.sh.evil.test/react','https://esm.sh/react?access_token=secret','https://name:secret@esm.sh/react',...['apiKey','accessToken','authToken','authorization','jwt','private-key'].map(key => `https://esm.sh/react?${key}=secret`)]) expect(safeNativeModuleUrl(url)).toBe(false)
    await expect(cachedWidgetModuleImports([{path:'index.js',code:'import "https://evil.test/library.js";'}],async()=>null)).rejects.toThrow()
  })
  it.each([
    'export const worker = new Worker(new URL("worker.js", import.meta.url));',
    'export const wasm = new URL("engine.wasm", import.meta.url);',
    'export const load = name => import(name);',
    'export const load = name => import(`./${name}.js`);',
  ])('preserves original online CDN loading and refuses incomplete offline assets: %s', async source => {
    const files=[{path:'index.js',code:'import "https://esm.sh/example.mjs";'}]
    const load=async (url:string)=>({url,baseUrl:url,source})
    const online=await widgetModuleCachePlan(files,load,false)
    expect(online.imports).toEqual({})
    expect(online.warning).toContain('needs a connection')
    await expect(widgetModuleCachePlan(files,load,true)).rejects.toThrow('needs a connection')
  })
})
describe('owner-scoped native offline bootstrap', () => {
  const proof={ownerId:'a',widgetId:'water',token:null,allowed:true,onlineAuth:false}
  const payload={id:'water',title:'Water',code:'export function render(){}',versionId:'v1',state:{count:6},storeItems:[],persistenceLoaded:true,stateRevision:'r1',storeRevisions:{}}
  it('reopens exact cached data after a transport outage without needing a JWT in storage', async () => {
    const launch = await loadNativeWidget('water', async <T>(method:string) => {
      if(method==='bootstrap')return proof as T
      if(method==='loadPayload')throw new Error('offline: unavailable')
      return payload as T
    })
    expect(launch.offline).toBe(true);expect(launch.payload.state).toEqual({count:6});expect(launch.proof.token).toBeNull()
  })
  it('never falls back to cached private data after a permission failure or owner mismatch', async () => {
    let reads=0
    await expect(loadNativeWidget('water',async <T>(method:string)=>{if(method==='bootstrap')return proof as T;if(method==='readPayload'){reads++;return payload as T}throw new Error('access: revoked')})).rejects.toThrow('access: revoked')
    expect(reads).toBe(0)
    await expect(loadNativeWidget('another-widget',async <T>()=>proof as T)).rejects.toThrow('current account')
  })
})
