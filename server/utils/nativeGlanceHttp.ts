import type {AppManifest} from '~/widgets/apps/manifest'
import {parseOpenHttpUrl} from './openHttp'
import {checkOutbound,parseAllowedHosts} from '../../workers/widget-apps-outbound/src/index.mjs'
const MAX_BYTES=32_000
const HEADERS=new Set(['accept','accept-language','authorization','x-api-key','x-apisports-key','x-rapidapi-key','x-rapidapi-host','x-tenant'])
/** This runs only after a signed read-only invocation has passed WaAuth. */
export async function nativeGlanceHttp(manifest:AppManifest,body:Record<string,unknown>,fetchImpl:typeof fetch=fetch) {
 if (body.method!==undefined && body.method!=='GET') throw new Error('Native glance HTTP is GET-only')
 const url=parseOpenHttpUrl(typeof body.url==='string' ? body.url : '')
 const verdict=checkOutbound(url.toString(),parseAllowedHosts((manifest.permissions?.egress ?? []).join(',')))
 if (!verdict.ok) throw new Error(verdict.reason)
 const headers:Record<string,string>={'cache-control':'no-cache'}
 if (body.headers && typeof body.headers==='object') for(const[key,value]of Object.entries(body.headers)) if(HEADERS.has(key.toLowerCase()) && typeof value==='string' && value.length<=1000) headers[key.toLowerCase()]=value
 const response=await fetchImpl(url,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(2000)})
 if (Number(response.headers.get('content-length'))>MAX_BYTES) { await response.body?.cancel();throw new Error('Native glance source is too large') }
 let bytes=0,text=''
 const decoder=new TextDecoder()
 const reader=response.body?.getReader()
 if(reader) for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>MAX_BYTES){await reader.cancel();throw new Error('Native glance source is too large')}text+=decoder.decode(part.value,{stream:true})}
 text+=decoder.decode()
 const safeHeaders:Record<string,string>={}
 for(const key of ['content-type','date','last-modified','etag','age']){const value=response.headers.get(key);if(value)safeHeaders[key]=value}
 return {status:response.status,text,headers:safeHeaders}
}
