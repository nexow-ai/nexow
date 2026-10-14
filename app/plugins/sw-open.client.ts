// Take "open this" requests from the service worker without reloading the page.
//
// The other half of public/sw-push.js's notificationclick: instead of navigating the open
// window (a full document load — see app/native/openRequest.ts for why that hurt), the
// worker posts a message and this opens the target in place — a query on the dashboard
// through the deep-link engine, another page by client-side navigation. The reply on the
// message's port is what tells the worker not to fall back to the old hard navigation.
//
// Registered at plugin time, not on `app:mounted`: the worker may answer a notification
// tap the moment a backgrounded page is thawed, and a message with nobody listening is
// the one that makes it fall back to a reload.
import { useDeepLinks } from '~/composables/ui-chrome/useDeepLinks'
import { OPEN_MESSAGE_TYPE, planOpenRequest } from '~/native/openRequest'
import type { DeepLinkQuery } from '~/deeplink/params'

export default defineNuxtPlugin((nuxtApp) => {
  if (!('serviceWorker' in navigator)) return

  const router = useRouter()

  navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { type?: unknown, url?: unknown } | null
    if (!data || data.type !== OPEN_MESSAGE_TYPE) return

    const plan = planOpenRequest(data.url, window.location.origin, router.currentRoute.value.path)
    // Answer even when there is nothing to do (a malformed or foreign URL): the worker
    // reads silence as "an older page that cannot take this" and would navigate it.
    event.ports[0]?.postMessage({ handled: true })
    if (!plan) return

    void nuxtApp.runWithContext(() => {
      if (plan.kind === 'query') useDeepLinks().applyQuery(plan.query as DeepLinkQuery)
      else return navigateTo(plan.to)
    })
  })
})
