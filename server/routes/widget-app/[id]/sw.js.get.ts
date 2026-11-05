import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { widgetAppPath } from '~/widgets/pwa/contract'

export default defineEventHandler((event) => {
  const path = widgetAppPath(getRouterParam(event, 'id') ?? '')
  setHeader(event, 'content-type', 'application/javascript')
  setHeader(event, 'cache-control', 'no-cache')
  setHeader(event, 'service-worker-allowed', path)
  // Network only. Never cache HTML sessions, widget code, state, API responses or tokens.
  // A failed cold launch receives an honest offline page, not the dashboard shell.
  return `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate' || !new URL(event.request.url).pathname.startsWith(${JSON.stringify(path)})) return;
  event.respondWith(fetch(event.request).catch(() => new Response(${JSON.stringify('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Nexow · Offline</title><body style="font:16px system-ui;padding:48px 24px;max-width:420px;margin:auto"><h1>You’re offline / Hors connexion</h1><p>This widget needs an internet connection. / Ce widget nécessite une connexion Internet.</p><button onclick="location.reload()" style="padding:12px 20px;font:inherit">Retry / Réessayer</button></body></html>')}, {status: 503, headers: {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'}})));
});`
})
