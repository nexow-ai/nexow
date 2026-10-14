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

// Scoped in a function: importScripts shares ONE global lexical scope with the generated
// sw.js, and a top-level name clash there is a SyntaxError that takes the whole worker down.
;(() => {
  // Ask an already-open window to open `url` ITSELF, in place. Resolves true once the page
  // confirms on the reply port, false when it never does (an older page that predates this
  // message — a tab left open across a deploy) or the message cannot be sent at all.
  // Message type and reply shape mirror app/native/openRequest.ts; keep the two in step.
  const OPEN_MESSAGE_TYPE = 'nexow:open'
  // Generous: the page may have been frozen in the background a moment ago and only starts
  // running again because it was just focused.
  const OPEN_ACK_MS = 2500

  function openInPlace(client, url) {
    return new Promise((resolve) => {
      let channel
      try {
        channel = new MessageChannel()
      } catch {
        resolve(false)
        return
      }
      const timer = setTimeout(() => resolve(false), OPEN_ACK_MS)
      channel.port1.onmessage = (e) => {
        clearTimeout(timer)
        resolve(!!(e.data && e.data.handled))
      }
      try {
        client.postMessage({ type: OPEN_MESSAGE_TYPE, url }, [channel.port2])
      } catch {
        clearTimeout(timer)
        resolve(false)
      }
    })
  }

  self.addEventListener('notificationclick', (event) => {
    event.notification.close()

    const target = (event.notification.data && event.notification.data.url) || '/'

    // Focus an existing window rather than opening a second copy of the app.
    event.waitUntil((async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const scope = new URL(self.registration.scope)
      const url = new URL(target, scope).href

      const ours = clientList.filter((c) => new URL(c.url).origin === scope.origin && 'focus' in c)
      // The dashboard if one is open (matchAll lists the most recently focused first, so a
      // public profile or docs tab that happened to be touched last must not win).
      const client = ours.find((c) => new URL(c.url).pathname === '/') || ours[0]

      if (client) {
        // Focus FIRST: a backgrounded page only runs — and so only answers below — once it
        // is brought forward.
        try { await client.focus() } catch {}
        // Do NOT navigate it. client.navigate() is a brand-new document load: the splash, a
        // 25s+ cold boot, every widget sandbox rebuilt and all in-memory state lost, only to
        // bring a window forward. It also fired on nearly every click, because a live
        // dashboard's address bar carries `?x=..&y=..` and so is never byte-equal to the
        // payload URL. The page opens the target in place instead.
        if (await openInPlace(client, url)) return
        // Nobody answered: an older build in a tab left open across a deploy. Only that one
        // gets the legacy hard navigation. navigate() can reject (cross-origin, or a client
        // that's mid-unload); focusing without navigating still beats a duplicate window.
        try {
          if ('navigate' in client && client.url !== url) await client.navigate(url)
        } catch {}
        return
      }
      if (self.clients.openWindow) return self.clients.openWindow(url)
    })())
  })
})()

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
