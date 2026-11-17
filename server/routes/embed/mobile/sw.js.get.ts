import { defineEventHandler, setHeader } from 'h3'

/** Only public generic HTML and same-origin Nuxt build assets. Private payloads,
 * API responses and credentials never enter a service-worker cache. */
export const mobileShellWorker = `
const CACHE='nexow-mobile-widget-shell-v1', SHELL='/embed/mobile/__shell', LIMIT=600;
const localeAsset = url => url.origin===self.location.origin && !url.search && !url.hash && (/^\\/_i18n\\/[a-f0-9]{8}\\/(en|es|pt|fr|de|zh|ja)\\/messages\\.json$/.test(url.pathname)||/^\\/i18n\\/(es|pt|fr|de|zh|ja)\\.[a-f0-9]{10}\\.json$/.test(url.pathname));
const asset = url => url.origin===self.location.origin && (localeAsset(url)||(url.pathname.startsWith('/_nuxt/') && !url.pathname.endsWith('/latest.json') && /\\.(?:m?js|css|woff2?|ttf|png|svg)(?:$|\\?)/.test(url.pathname)));
async function validateAsset(url,response){
 if(!response.ok||response.redirected)throw Error('Build asset unavailable');
 if(localeAsset(url)){
  if((response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase()!=='application/json')throw Error('Invalid public language asset');
  const data=await response.clone().json();if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid public language asset');
 }
 return response;
}
async function shell(timeout=0){
 const controller=timeout?new AbortController():null;
 const timer=timeout?setTimeout(()=>controller.abort(),timeout):null;
 let response;
 try{response=await fetch(SHELL,{cache:'no-store',credentials:'omit',...(controller?{signal:controller.signal}:{})});}
 finally{if(timer!==null)clearTimeout(timer);}
 if(!response.ok||response.redirected||!(response.headers.get('content-type')||'').includes('text/html'))throw Error('Invalid public shell');
 return response;
}
function navigation(response){
 // A fetched/cached response carries __shell as its URL. A navigation must
 // retain the requested widget URL so native owner/scope validation stays exact.
 // Fetch has already decoded the stream; encoded byte headers are now stale.
 const headers=new Headers(response.headers);headers.delete('content-encoding');headers.delete('content-length');
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
async function buildFile(url,seen){
 if(!asset(url)||seen.has(url.href))return;
 if(seen.size>=LIMIT)throw Error('Offline asset limit');seen.add(url.href);
 const cache=await caches.open(CACHE);let response=await cache.match(url.href);
 if(!response){response=await validateAsset(url,await fetch(url.href,{credentials:'omit'}));await cache.put(url.href,response.clone());}
 // JS dependencies are supplied from the current document's actual resource
 // entries. Never scan its route table: quoted lazy chunks belong to routes the
 // user has not opened and would turn one widget into an entire-app download.
 if(/\\.css$/.test(url.pathname)){
  const source=await response.clone().text();const dependencies=[];
  const refs=source.matchAll(/(?:url\\(\\s*|@import\\s*)["']?([^\\s"'()]+\\.(?:css|woff2?|ttf|png|svg))(?:["']?\\s*\\)?)/g);
  for(const match of refs){const child=new URL(match[1],url.href);if(asset(child))dependencies.push(child);}
  for(const child of dependencies)await buildFile(child,seen);
 }
}
self.addEventListener('install',()=>{self.skipWaiting();});
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('message',event=>{
 if(event.data?.type!=='warm'||!event.ports[0])return;
 event.waitUntil((async()=>{try{
  const candidate=await shell(),seen=new Set();
  for(const value of event.data.resources||[])await buildFile(new URL(value,self.location.origin),seen);
  // Promote HTML only after its current-build assets are durable. A deployment
  // racing this page, or a failed warm, must preserve the last working shell.
  const html=await candidate.clone().text();
  for(const match of html.matchAll(/(?:src|href)=["']([^"']+)["']/g)){
   const url=new URL(match[1],self.location.origin);
   if(asset(url)&&!seen.has(url.href))throw Error('Widget screen build changed');
  }
  await(await caches.open(CACHE)).put(SHELL,candidate);
  event.ports[0].postMessage({ok:true});
 }catch(_){event.ports[0].postMessage({ok:false});}})());
});
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);if(request.method!=='GET'||url.origin!==self.location.origin)return;
 if(request.mode==='navigate'&&url.pathname.startsWith('/embed/mobile/')&&!url.pathname.endsWith('/sw.js')){
  event.respondWith((async()=>{try{return navigation(await shell(4000));}catch(error){const cached=await(await caches.open(CACHE)).match(SHELL);if(cached)return navigation(cached);throw error;}})());return;
 }
 if(asset(url))event.respondWith((async()=>{const cache=await caches.open(CACHE);const saved=await cache.match(url.href);if(saved)return saved;const response=localeAsset(url)?await fetch(url.href,{credentials:'omit'}):await fetch(request);if(response.ok&&!response.redirected){await validateAsset(url,response);await cache.put(url.href,response.clone());}return response;})());
});`

export default defineEventHandler(event => {
  setHeader(event, 'content-type', 'application/javascript')
  setHeader(event, 'cache-control', 'no-cache')
  setHeader(event, 'service-worker-allowed', '/embed/mobile/')
  return mobileShellWorker
})
