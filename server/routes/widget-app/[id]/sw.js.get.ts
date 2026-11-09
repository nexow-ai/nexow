import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { widgetAppPath } from '~/widgets/pwa/contract'

// Makes a launch instant and possible offline by keeping the page shell and the build's own
// files, which hold nothing private. Never API responses, never widget code, state or
// tokens: on-device widget data lives only in ~/widgets/pwa/payloadCache, which is wiped with
// the session. A worker cache would outlive that wipe.
//
// Every app on this host shares one cache, because the shell is the same document for all of
// them: the first app warms it for the rest. A build's files are content-hashed, so a cached
// one can't go stale, and an old shell keeps working until the background refresh replaces
// it. If an old shell asks for a file that no longer exists, Nuxt reloads, and the reload gets
// the refreshed shell.
const CACHE = 'nexow-widget-app-shell-v1'
const MAX_ENTRIES = 300
const SHELL_KEY = '/widget-app/__shell'

export default defineEventHandler((event) => {
  const path = widgetAppPath(getRouterParam(event, 'id') ?? '')
  setHeader(event, 'content-type', 'application/javascript')
  setHeader(event, 'cache-control', 'no-cache')
  setHeader(event, 'service-worker-allowed', path)
  const offline = '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Offline</title><body style="font:16px system-ui;padding:48px 24px;max-width:420px;margin:auto"><h1>You’re offline</h1><p>Connect to the internet once to finish setting up this app.</p><p lang="es">Conéctate a internet una vez para terminar de configurar esta app.</p><button onclick="location.reload()" style="padding:12px 20px;font:inherit">Retry / Reintentar</button></body></html>'
  return `const SCOPE = ${JSON.stringify(path)};
const CACHE = ${JSON.stringify(CACHE)};
const SHELL = ${JSON.stringify(SHELL_KEY)};
const MAX_ENTRIES = ${MAX_ENTRIES};
const offlinePage = () => new Response(${JSON.stringify(offline)}, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
const isHtml = (response) => (response.headers.get('content-type') || '').includes('text/html');
async function refreshShell() {
  const response = await fetch(SCOPE, { cache: 'no-store', credentials: 'omit' });
  // A redirect or an error page must never become what every later launch opens.
  if (response.ok && !response.redirected && isHtml(response)) {
    const cache = await caches.open(CACHE);
    await cache.put(SHELL, response.clone());
  }
  return response;
}
async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) {
    if (new URL(key.url).pathname !== SHELL) await cache.delete(key);
  }
}
async function buildFile(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    await trim(cache);
  }
  return response;
}
self.addEventListener('install', (event) => {
  self.skipWaiting();
  // Best effort: the app still works on the network if this fails.
  event.waitUntil(refreshShell().catch(() => undefined));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    if (!url.pathname.startsWith(SCOPE)) return;
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const shell = await cache.match(SHELL);
      if (shell) {
        event.waitUntil(refreshShell().catch(() => undefined));
        return shell;
      }
      return refreshShell().catch(() => offlinePage());
    })());
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/_nuxt/') && !url.pathname.endsWith('/latest.json')) event.respondWith(buildFile(request));
});`
})
