// Desktop notifications through the browser Notification API — opt-in, and
// only fired while the tab is hidden (the in-app inbox/toasts cover the
// visible case). No server push: this works exactly as long as the app is
// open somewhere; true push would need a service-worker + VAPID pipeline.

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

  function notifyOs(title: string, body?: string): void {
    if (!supported || !enabled.value) return
    if (Notification.permission !== 'granted') return
    if (document.visibilityState === 'visible') return
    try {
      // eslint-disable-next-line no-new
      new Notification(title, { body })
    } catch {
      // Some platforms (e.g. Android Chrome) reject page-scoped notifications.
    }
  }

  return { enabled, supported, permission, toggle, notifyOs }
}
