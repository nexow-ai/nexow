/* eslint-disable */
// Push + notification-click handling, imported into the generated service worker.
//
// WHY A SEPARATE FILE. @vite-pwa/nuxt runs the `generateSW` strategy — workbox
// writes sw.js from the config in nuxt.config, and there is no source file of
// ours to add listeners to. Switching to `injectManifest` would mean owning the
// entire precache/runtime-caching setup by hand (a large, load-bearing block of
// that config: the navigateFallback denylist, the CCXT chunk carve-out, the size
// cap). `workbox.importScripts` is the seam built for exactly this: keep the
// generated worker, bolt on the two listeners it doesn't know about.
//
// Plain JS, no bundler, no imports — it is loaded verbatim by importScripts from
// the SW global scope. The payload field names mirror app/native/pushContract.ts;
// keep the two in step.

self.addEventListener('push', (event) => {
  if (!event.data) return

  let payload
  try {
    payload = event.data.json()
  } catch {
    // A push with a non-JSON body isn't ours. Showing the raw bytes would be
    // worse than showing nothing.
    return
  }
  if (!payload || typeof payload.title !== 'string' || !payload.title) return

  const options = {
    body: typeof payload.body === 'string' ? payload.body : undefined,
    icon: '/pwa-192x192.png',
    // Android draws the status-bar badge from the ALPHA channel only and tints
    // it, so the existing mark works as-is — no separate monochrome asset.
    badge: '/favicon-black.png',
    // Same tag replaces rather than stacks: a bot firing every minute must not
    // leave sixty entries on the lock screen.
    tag: typeof payload.tag === 'string' ? payload.tag : undefined,
    renotify: typeof payload.tag === 'string',
    timestamp: typeof payload.at === 'number' ? payload.at : Date.now(),
    data: {
      url: typeof payload.url === 'string' ? payload.url : '/',
      topic: typeof payload.topic === 'string' ? payload.topic : 'system',
      extra: payload.data && typeof payload.data === 'object' ? payload.data : {}
    }
  }

  // waitUntil is mandatory: the browser terminates the worker as soon as the
  // handler returns, and a pending showNotification would be killed with it.
  // Chrome also penalises origins that receive a push and show nothing.
  event.waitUntil(self.registration.showNotification(payload.title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const target = (event.notification.data && event.notification.data.url) || '/'

  // Focus an existing window rather than opening a second copy of the app —
  // and navigate it, since the tab that was already open is rarely on the page
  // the notification points at.
  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const scope = new URL(self.registration.scope)
    const url = new URL(target, scope).href

    for (const client of clientList) {
      if (new URL(client.url).origin !== scope.origin) continue
      if ('focus' in client) {
        // navigate() can reject (cross-origin, or a client that's mid-unload);
        // focusing without navigating still beats opening a duplicate window.
        try {
          if ('navigate' in client && client.url !== url) await client.navigate(url)
        } catch {}
        return client.focus()
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url)
  })())
})

// The push service can rotate a subscription on its own (key rotation, quota
// reset). The browser fires this instead of silently dropping delivery — an
// unhandled pushsubscriptionchange is the classic "push stopped working after a
// few weeks" bug. Re-subscribe with the same server key and tell the API.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const old = event.oldSubscription || (await self.registration.pushManager.getSubscription())
      const applicationServerKey
        = (event.newSubscription && event.newSubscription.options.applicationServerKey)
          || (old && old.options && old.options.applicationServerKey)
      if (!applicationServerKey) return

      const fresh
        = event.newSubscription
          || (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }))

      const json = fresh.toJSON()
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ endpoint: fresh.endpoint, keys: json.keys })
      })
      if (old && old.endpoint && old.endpoint !== fresh.endpoint) {
        await fetch('/api/push/unsubscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ endpoint: old.endpoint })
        })
      }
    } catch {
      // Nothing useful to do from a worker with no UI. The app re-syncs its
      // subscription on next boot (usePushNotifications.syncSubscription).
    }
  })())
})
