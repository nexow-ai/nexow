// LOCAL OS notifications — the ones this tab raises itself while it is open but
// hidden. The other half, notifications that arrive when the app is CLOSED, is
// Web Push (usePushNotifications); the two are complementary and share only the
// browser's notification permission.
//
// Why this still exists now that push does: push costs a server round trip per
// alert and is bounded by the deployment having VAPID keys. A DM that lands via
// Realtime in an open-but-backgrounded tab needs neither.
//
// Delivery goes through the SERVICE WORKER when there is one. `new Notification()`
// from a page is deprecated and outright rejected on Android Chrome (the old
// comment here noted that as an accepted loss) and in installed iOS PWAs —
// registration.showNotification() is the path that works everywhere.

export function useOsNotifications() {
  const enabled = usePersistedBooleanState('nexow-community-os-notify')
  const supported = import.meta.client && 'Notification' in window
  const permission = ref<NotificationPermission | null>(supported ? Notification.permission : null)

  /** Flip the opt-in; turning on asks for browser permission first. */
  async function toggle(): Promise<void> {
    if (!supported) return
    if (enabled.value) {
      enabled.value = false
      return
    }
    let perm = Notification.permission
    if (perm === 'default') perm = await Notification.requestPermission()
    permission.value = perm
    enabled.value = perm === 'granted'
  }

  function notifyOs(title: string, body?: string, options: { tag?: string, url?: string } = {}): void {
    if (!supported || !enabled.value) return
    if (Notification.permission !== 'granted') return
    // The in-app inbox and toasts already cover a visible tab; a second banner
    // over a window the user is looking at is just noise.
    if (document.visibilityState === 'visible') return

    void (async () => {
      try {
        const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null
        if (reg) {
          // Same shape the push handler builds, so a local alert and a pushed one
          // look identical — including click-to-focus, which the SW owns.
          await reg.showNotification(title, {
            body,
            icon: '/pwa-192x192.png',
            badge: '/favicon-black.png',
            tag: options.tag,
            data: { url: options.url ?? '/', topic: 'system' }
          })
          return
        }
        // No worker (dev without devOptions): the page-scoped constructor is the
        // only path left, and it does work on desktop browsers.
        // eslint-disable-next-line no-new
        new Notification(title, { body })
      } catch {
        // Platform refused it. Nothing depends on an OS banner having appeared.
      }
    })()
  }

  return { enabled, supported, permission, toggle, notifyOs }
}
